/**
 * Sightline Profile Vault — the on-device database.
 *
 * Runs in the Electron MAIN process only. The renderer talks to it through the
 * IPC bridge in ./ipc; the browser bridge never talks to it directly.
 *
 * Safety rules enforced here (not just in the UI):
 *   1. Nothing is readable while locked; auto-locks after inactivity.
 *   2. Never-store details (passwords, cards, OTPs, Aadhaar) are rejected by
 *      both TypeScript checks and SQLite triggers.
 *   3. A value only leaves the vault for filling via revealForFill(), which
 *      requires an active session on an approved site AND a matching,
 *      unexpired user approval. Sensitive details need their own single-use
 *      approval every time.
 *   4. The AI layer only ever gets describeProfileForAI(): keys, no values.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { BUILTIN_FIELDS } from './catalog';
import type {
  AccessibilitySettings, ActivityEntry, ActivityQuery, AiFieldDescriptor, Approval, ApprovalKind,
  ApprovedSite, CatalogEntry, CustomFieldInput, DisplayField, FieldSource, FillPreviewItem, FillRecord,
  FillSession, LogInput, Profile, RecordApprovalInput, RevealForFillInput, RevealForFillResult,
  SessionStatus, SetFieldInput, SetupResult, SiteCheck, StartSessionResult, Sensitivity, VaultStatus,
} from './contracts';
import {
  blindIndex, checkKdf, DEFAULT_KDF, DecryptError, decrypt, decryptString, deriveIndexKey, encrypt,
  generateRecoveryCode, KdfParams, mixKeys, normalizeRecoveryCode, randomKey, scrypt, zero,
} from './crypto';
import type { DriverName, SqlDriver, SqlParam } from './driver';
import { configureConnection, openDatabase, toBuffer, transaction } from './driver';
import { hostMatches, isSecureEnough, looksLike, parseSite, type ParsedSite } from './domain';
import { mapSqlError, VaultError } from './errors';
import { migrate } from './migrations';
import { maskValue, normalizeValue, slugify } from './values';

// ── Device keychain abstraction ─────────────────────────────────────────────
/**
 * Wraps the OS keychain. In Electron use `electronSafeStorageProtector()` from
 * ./ipc/electron-main. Without one (tests, scripts) the vault still works but
 * the PIN alone protects the data key.
 */
export interface DeviceKeyProtector {
  readonly name: string;
  protect(data: Buffer): Buffer | Promise<Buffer>;
  unprotect(data: Buffer): Buffer | Promise<Buffer>;
}

export interface VaultOptions {
  /** File path, or ':memory:' for tests. */
  path: string;
  driver?: DriverName;
  /** Inject an already-open connection instead of `path`/`driver`. */
  db?: SqlDriver;
  deviceProtector?: DeviceKeyProtector | null;
  /** Called before unlockWithDevice(); throw to refuse (e.g. Touch ID prompt). */
  deviceUnlockGate?: () => Promise<void>;
  kdf?: KdfParams;
  /** Override for tests. */
  now?: () => Date;
}

// ── Tunables ────────────────────────────────────────────────────────────────
const APPROVAL_TTL_MS: Record<ApprovalKind, number> = {
  fill_batch: 5 * 60_000,
  sensitive_field: 60_000,
  final_action: 60_000,
  save_detail: 5 * 60_000,
};
const MAX_FREE_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 30_000;
const MAX_BACKOFF_MS = 60 * 60_000;
const BACKUP_FORMAT = 'sightline-vault-backup';
const REAUTH_WINDOW_MS = 60_000;
const MAX_BACKUP_BYTES = 10 * 1024 * 1024;
const NO_KEYCHAIN_WARNING =
  'This device has no secure keychain, so only your PIN protects your saved details. Use a longer PIN or passphrase.';

// ── Row shapes ──────────────────────────────────────────────────────────────
interface MetaRow {
  kdf_params: string;
  pin_salt: Uint8Array;
  dek_wrapped_pin: Uint8Array;
  recovery_salt: Uint8Array;
  dek_wrapped_recovery: Uint8Array;
  device_secret_protected: Uint8Array | null;
  dek_wrapped_device: Uint8Array | null;
  failed_unlocks: number;
  locked_until: string | null;
  auto_lock_minutes: number;
}
interface CatalogRow {
  key: string; category: string; label: string; default_sensitivity: string; never_store: number;
  value_format: string; enum_values: string; autocomplete: string; synonyms: string; is_builtin: number;
}
interface FieldRow {
  field_key: string; value_enc: Uint8Array; sensitivity: Sensitivity; source: FieldSource; updated_at: string;
}
interface SessionRow {
  id: string; profile_id: string; site_id: number | null; origin_enc: Uint8Array;
  status: SessionStatus; block_reason: string | null; started_at: string; ended_at: string | null;
}
interface SiteRow {
  id: number; profile_id: string; origin_index: string; site_enc: Uint8Array; include_subdomains: number;
  approved_at: string; last_used_at: string | null; revoked_at: string | null;
}
/** Decrypted approved site. */
interface Site extends ParsedSite {
  id: number; profileId: string; displayName: string | null; includeSubdomains: boolean;
  approvedAt: string; lastUsedAt: string | null; revokedAt: string | null;
}
interface ApprovalRow {
  id: string; session_id: string; kind: ApprovalKind; field_keys: string; decision: 'approved' | 'denied';
  method: Approval['method']; created_at: string; expires_at: string; consumed_at: string | null;
}

const aad = {
  field: (profileId: string, key: string) => `pf|${profileId}|${key}`,
  dekPin: 'dek|pin',
  dekRecovery: 'dek|recovery',
  title: (sessionId: string) => `session|${sessionId}`,
  sessionOrigin: (sessionId: string) => `session-origin|${sessionId}`,
  site: (profileId: string, originIndex: string) => `site|${profileId}|${originIndex}`,
  prev: (sessionId: string, ref: string, at: string) => `fill|${sessionId}|${ref}|${at}`,
  log: (ts: string, stage: string) => `log|${ts}|${stage}`,
  backup: 'backup|v1',
};

export class Vault {
  private readonly db: SqlDriver;
  private readonly protector: DeviceKeyProtector | null;
  private readonly gate?: () => Promise<void>;
  private readonly kdf: KdfParams;
  private readonly clock: () => Date;
  private dek: Buffer | null = null;
  private indexKey: Buffer | null = null;
  private reauthUntil = 0;
  private lockTimer: NodeJS.Timeout | null = null;
  private lockListeners = new Set<() => void>();
  private catalogCache: Map<string, CatalogEntry> | null = null;
  readonly driver: DriverName | 'injected';

  // ── Construction ────────────────────────────────────────────────────────
  static open(opts: VaultOptions): Vault {
    return new Vault(opts);
  }

  private constructor(opts: VaultOptions) {
    if (opts.db) {
      this.db = opts.db;
      this.driver = 'injected';
    } else {
      const { db, driver } = openDatabase(opts.path, opts.driver);
      this.db = db;
      this.driver = driver;
    }
    configureConnection(this.db, opts.path === ':memory:');
    this.protector = opts.deviceProtector ?? null;
    this.gate = opts.deviceUnlockGate;
    this.kdf = opts.kdf ?? DEFAULT_KDF;
    this.clock = opts.now ?? (() => new Date());
    migrate(this.db);
    this.seedCatalog();
  }

  close(): void {
    this.lock();
    this.db.close();
  }

  // ── Small helpers ───────────────────────────────────────────────────────
  private nowIso(offsetMs = 0): string {
    return new Date(this.clock().getTime() + offsetMs).toISOString();
  }

  private run(sql: string, ...params: SqlParam[]) {
    try {
      return this.db.prepare(sql).run(...params);
    } catch (e) {
      mapSqlError(e);
    }
  }

  private get<T>(sql: string, ...params: SqlParam[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  private all<T>(sql: string, ...params: SqlParam[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }

  private tx<T>(fn: () => T): T {
    try {
      return transaction(this.db, fn);
    } catch (e) {
      mapSqlError(e);
    }
  }

  private meta(): MetaRow | undefined {
    return this.get<MetaRow>('SELECT * FROM vault_meta WHERE id = 1');
  }

  private requireMeta(): MetaRow {
    const m = this.meta();
    if (!m) throw new VaultError('NOT_INITIALIZED', 'Set up Sightline first.');
    return m;
  }

  /** Every authorised operation goes through here: checks unlock + resets auto-lock. */
  private key(): Buffer {
    if (!this.dek) throw new VaultError('LOCKED', 'Sightline is locked. Unlock with your PIN.');
    this.touch();
    return this.dek;
  }

  private touch(): void {
    if (this.lockTimer) clearTimeout(this.lockTimer);
    const minutes = this.meta()?.auto_lock_minutes ?? 5;
    this.lockTimer = setTimeout(() => this.lock(), minutes * 60_000);
    this.lockTimer.unref?.();
  }

  private requireProfile(profileId: string): void {
    if (!this.get('SELECT 1 FROM profiles WHERE id = ?', profileId))
      throw new VaultError('NOT_FOUND', 'Profile not found.');
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────
  status(): VaultStatus {
    const m = this.meta();
    const lockedUntil = m?.locked_until && m.locked_until > this.nowIso() ? m.locked_until : null;
    return {
      initialized: !!m,
      unlocked: !!this.dek,
      deviceUnlockAvailable: !!this.protector,
      deviceUnlockEnabled: !!m?.dek_wrapped_device,
      lockedUntil,
      autoLockMinutes: m?.auto_lock_minutes ?? 5,
      recentlyVerified: !!this.dek && this.reauthUntil > this.clock().getTime(),
      warnings: this.protector ? [] : [NO_KEYCHAIN_WARNING],
    };
  }

  isUnlocked(): boolean {
    return !!this.dek;
  }

  /** Subscribe to lock events (auto-lock or manual). Returns an unsubscribe fn. */
  onLock(listener: () => void): () => void {
    this.lockListeners.add(listener);
    return () => this.lockListeners.delete(listener);
  }

  lock(): VaultStatus {
    if (this.lockTimer) clearTimeout(this.lockTimer);
    this.lockTimer = null;
    const wasUnlocked = !!this.dek;
    zero(this.dek, this.indexKey);
    this.dek = null;
    this.indexKey = null;
    this.reauthUntil = 0;
    if (wasUnlocked) for (const l of this.lockListeners) l();
    return this.status();
  }

  private validatePin(pin: string): void {
    if (typeof pin !== 'string' || pin.length < 6 || pin.length > 64)
      throw new VaultError('INVALID_INPUT', 'Use a PIN or passphrase of at least 6 characters.');
    if (/^(\d)\1+$/.test(pin) || pin === '123456' || pin === '654321')
      throw new VaultError('INVALID_INPUT', 'That PIN is too easy to guess.');
  }

  private async deviceSecret(m: MetaRow): Promise<Buffer | null> {
    if (!m.device_secret_protected) return null;
    if (!this.protector)
      throw new VaultError('DEVICE_UNLOCK_UNAVAILABLE', 'This vault is tied to the device keychain. Open it in the Sightline app, or use your recovery code.');
    return Buffer.from(await this.protector.unprotect(toBuffer(m.device_secret_protected)));
  }

  private async wrapWithPin(dek: Buffer, pin: string, deviceSecret: Buffer | null) {
    const salt = randomBytes(16);
    const pinKey = await scrypt(pin, salt, this.kdf);
    const kek = mixKeys(pinKey, deviceSecret, 'sightline/pin-kek/v1');
    const wrapped = encrypt(kek, dek, aad.dekPin);
    zero(pinKey, kek);
    return { salt, wrapped };
  }

  async setup(input: { pin: string; profileName: string }): Promise<SetupResult> {
    if (this.meta()) throw new VaultError('ALREADY_INITIALIZED', 'Sightline is already set up.');
    this.validatePin(input.pin);
    const profileName = (input.profileName ?? '').trim() || 'Me';

    const dek = randomKey();
    const devSecret = this.protector ? randomKey() : null;
    const devSecretProtected = devSecret ? Buffer.from(await this.protector!.protect(devSecret)) : null;
    const pin = await this.wrapWithPin(dek, input.pin, devSecret);

    const recoveryCode = generateRecoveryCode();
    const recSalt = randomBytes(16);
    const recKey = await scrypt(normalizeRecoveryCode(recoveryCode), recSalt, this.kdf);
    const recKek = mixKeys(recKey, null, 'sightline/recovery-kek/v1');
    const recWrapped = encrypt(recKek, dek, aad.dekRecovery);
    zero(recKey, recKek, devSecret);

    const now = this.nowIso();
    const profileId = randomUUID();
    this.tx(() => {
      this.run(
        `INSERT INTO vault_meta (id, created_at, kdf_params, pin_salt, dek_wrapped_pin, recovery_salt,
           dek_wrapped_recovery, device_secret_protected) VALUES (1, ?, ?, ?, ?, ?, ?, ?)`,
        now, JSON.stringify(this.kdf), pin.salt, pin.wrapped, recSalt, recWrapped, devSecretProtected,
      );
      this.insertProfile(profileId, profileName, true, now);
    });
    this.setKey(dek, true);
    this.log({ profileId, stage: 'vault', importance: 'key', message: 'Your Sightline profile was created and locked with your PIN.' });
    return { profileId, recoveryCode };
  }

  private registerFailure(m: MetaRow): never {
    const failed = m.failed_unlocks + 1;
    let lockedUntil: string | null = null;
    if (failed >= MAX_FREE_ATTEMPTS) {
      const backoff = Math.min(BASE_BACKOFF_MS * 2 ** (failed - MAX_FREE_ATTEMPTS), MAX_BACKOFF_MS);
      lockedUntil = this.nowIso(backoff);
    }
    this.run('UPDATE vault_meta SET failed_unlocks = ?, locked_until = ? WHERE id = 1', failed, lockedUntil);
    if (lockedUntil)
      throw new VaultError('RATE_LIMITED', 'Too many wrong attempts. Please wait before trying again.', { retryAt: lockedUntil });
    throw new VaultError('BAD_CREDENTIALS', `That PIN didn't work. ${MAX_FREE_ATTEMPTS - failed} attempts left before a short wait.`);
  }

  private checkRateLimit(m: MetaRow): void {
    if (m.locked_until && m.locked_until > this.nowIso())
      throw new VaultError('RATE_LIMITED', 'Too many wrong attempts. Please wait before trying again.', { retryAt: m.locked_until });
  }

  /** KDF params stored in vault_meta, validated (a tampered file must not hang the app). */
  private storedKdf(m: MetaRow): KdfParams {
    let parsed: unknown = null;
    try { parsed = JSON.parse(m.kdf_params); } catch { /* fall through */ }
    const kdf = checkKdf(parsed);
    if (!kdf) throw new VaultError('INTERNAL', 'The Sightline data file is damaged. Restore from a backup.');
    return kdf;
  }

  /** Install a data key. `verified` = the user just proved it's them (PIN, recovery code, biometrics). */
  private setKey(dek: Buffer, verified: boolean): void {
    zero(this.dek, this.indexKey);
    this.dek = dek;
    this.indexKey = deriveIndexKey(dek);
    this.reauthUntil = verified ? this.clock().getTime() + REAUTH_WINDOW_MS : 0;
    this.touch();
  }

  private unlocked(dek: Buffer, verified: boolean): VaultStatus {
    this.run('UPDATE vault_meta SET failed_unlocks = 0, locked_until = NULL WHERE id = 1');
    this.setKey(dek, verified);
    return this.status();
  }

  /** Unwrap the data key with a PIN. Wrong PIN counts toward the back-off. */
  private async unwrapWithPin(m: MetaRow, pin: string): Promise<Buffer> {
    this.checkRateLimit(m);
    const devSecret = await this.deviceSecret(m);
    const pinKey = await scrypt(String(pin ?? ''), toBuffer(m.pin_salt), this.storedKdf(m));
    const kek = mixKeys(pinKey, devSecret, 'sightline/pin-kek/v1');
    try {
      return decrypt(kek, toBuffer(m.dek_wrapped_pin), aad.dekPin);
    } catch (e) {
      if (e instanceof DecryptError) this.registerFailure(m);
      throw e;
    } finally {
      zero(pinKey, kek, devSecret);
    }
  }

  async unlockWithPin(pin: string): Promise<VaultStatus> {
    const m = this.requireMeta();
    return this.unlocked(await this.unwrapWithPin(m, pin), true);
  }

  /** Biometric / OS-account unlock. Only works after setDeviceUnlock(true). */
  async unlockWithDevice(): Promise<VaultStatus> {
    const m = this.requireMeta();
    if (!this.protector || !m.dek_wrapped_device)
      throw new VaultError('DEVICE_UNLOCK_UNAVAILABLE', 'Device unlock is not turned on. Use your PIN.');
    try {
      if (this.gate) await this.gate();
      // Only a real biometric prompt counts as "the user just proved it's them".
      return this.unlocked(Buffer.from(await this.protector.unprotect(toBuffer(m.dek_wrapped_device))), !!this.gate);
    } catch (e) {
      if (e instanceof VaultError) throw e;
      throw new VaultError('DEVICE_UNLOCK_UNAVAILABLE', 'Device unlock failed. Use your PIN.');
    }
  }

  /**
   * Re-enter the PIN while unlocked. Opens a ~60 s window in which sensitive
   * details can be shown, a backup exported, or device unlock turned on —
   * so someone who walks up to an unlocked laptop can't read the passport number.
   */
  async reauthenticate(pin: string): Promise<VaultStatus> {
    this.key();
    const m = this.requireMeta();
    const dek = await this.unwrapWithPin(m, pin);
    zero(dek);
    this.run('UPDATE vault_meta SET failed_unlocks = 0, locked_until = NULL WHERE id = 1');
    this.reauthUntil = this.clock().getTime() + REAUTH_WINDOW_MS;
    this.touch();
    return this.status();
  }

  /** Re-check with biometrics. Requires a real prompt (deviceUnlockGate), e.g. Touch ID. */
  async reauthenticateWithDevice(): Promise<VaultStatus> {
    this.key();
    if (!this.gate) throw new VaultError('DEVICE_UNLOCK_UNAVAILABLE', 'Biometric check is not available here. Enter your PIN.');
    try {
      await this.gate();
    } catch {
      throw new VaultError('BAD_CREDENTIALS', 'The biometric check did not succeed. Enter your PIN.');
    }
    this.reauthUntil = this.clock().getTime() + REAUTH_WINDOW_MS;
    this.touch();
    return this.status();
  }

  private requireRecentAuth(what: string): void {
    if (this.reauthUntil <= this.clock().getTime())
      throw new VaultError('REAUTH_REQUIRED', `Please enter your PIN again to ${what}.`);
  }

  /** Forgot PIN: unlock with the recovery code and set a new PIN. */
  async recoverWithCode(input: { recoveryCode: string; newPin: string }): Promise<VaultStatus> {
    const m = this.requireMeta();
    this.checkRateLimit(m);
    this.validatePin(input.newPin);
    const recKey = await scrypt(normalizeRecoveryCode(String(input.recoveryCode ?? '')), toBuffer(m.recovery_salt), this.storedKdf(m));
    const kek = mixKeys(recKey, null, 'sightline/recovery-kek/v1');
    let dek: Buffer;
    try {
      dek = decrypt(kek, toBuffer(m.dek_wrapped_recovery), aad.dekRecovery);
    } catch (e) {
      if (e instanceof DecryptError) this.registerFailure(m);
      throw e;
    } finally {
      zero(recKey, kek);
    }
    // Possibly a new machine: bind the new PIN to a fresh device secret.
    const devSecret = this.protector ? randomKey() : null;
    const devSecretProtected = devSecret ? Buffer.from(await this.protector!.protect(devSecret)) : null;
    const pin = await this.wrapWithPin(dek, input.newPin, devSecret);
    zero(devSecret);
    this.run(
      `UPDATE vault_meta SET pin_salt = ?, dek_wrapped_pin = ?, device_secret_protected = ?, dek_wrapped_device = NULL WHERE id = 1`,
      pin.salt, pin.wrapped, devSecretProtected,
    );
    const status = this.unlocked(dek, true);
    this.log({ stage: 'vault', importance: 'key', message: 'You used your recovery code and set a new PIN.' });
    return status;
  }

  async changePin(input: { oldPin: string; newPin: string }): Promise<void> {
    this.validatePin(input.newPin);
    const m = this.requireMeta();
    const dek = await this.unwrapWithPin(m, input.oldPin);
    const devSecret = await this.deviceSecret(m);
    const pin = await this.wrapWithPin(dek, input.newPin, devSecret);
    zero(devSecret);
    this.run('UPDATE vault_meta SET pin_salt = ?, dek_wrapped_pin = ? WHERE id = 1', pin.salt, pin.wrapped);
    this.unlocked(dek, true);
    this.log({ stage: 'vault', importance: 'key', message: 'Your PIN was changed.' });
  }

  async setDeviceUnlock(enabled: boolean): Promise<VaultStatus> {
    const dek = this.key();
    if (enabled) {
      if (!this.protector) throw new VaultError('DEVICE_UNLOCK_UNAVAILABLE', 'This device has no secure keychain available.');
      this.requireRecentAuth('turn on device unlock');
      const wrapped = Buffer.from(await this.protector.protect(dek));
      this.run('UPDATE vault_meta SET dek_wrapped_device = ? WHERE id = 1', wrapped);
    } else {
      this.run('UPDATE vault_meta SET dek_wrapped_device = NULL WHERE id = 1');
    }
    this.log({ stage: 'vault', importance: 'key', message: enabled ? 'Device unlock turned on.' : 'Device unlock turned off.' });
    return this.status();
  }

  setAutoLockMinutes(minutes: number): VaultStatus {
    this.key();
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 240)
      throw new VaultError('INVALID_INPUT', 'Auto-lock must be between 1 and 240 minutes.');
    this.run('UPDATE vault_meta SET auto_lock_minutes = ? WHERE id = 1', minutes);
    this.touch();
    return this.status();
  }

  // ── Catalog ─────────────────────────────────────────────────────────────
  private seedCatalog(): void {
    const stmt = `INSERT INTO field_catalog (key, category, label, default_sensitivity, never_store, value_format,
        enum_values, autocomplete, synonyms, is_builtin, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      ON CONFLICT(key) DO UPDATE SET category = excluded.category, label = excluded.label,
        default_sensitivity = excluded.default_sensitivity, never_store = excluded.never_store,
        value_format = excluded.value_format, enum_values = excluded.enum_values,
        autocomplete = excluded.autocomplete, synonyms = excluded.synonyms, is_builtin = 1,
        sort_order = excluded.sort_order`;
    this.tx(() =>
      BUILTIN_FIELDS.forEach((f, i) =>
        this.run(stmt, f.key, f.category, f.label, f.sensitivity, f.neverStore ? 1 : 0, f.format ?? 'text',
          JSON.stringify(f.enumValues ?? []), JSON.stringify(f.autocomplete ?? []), JSON.stringify(f.synonyms ?? []), i * 10),
      ),
    );
    this.catalogCache = null;
  }

  private catalog(): Map<string, CatalogEntry> {
    if (!this.catalogCache) {
      const rows = this.all<CatalogRow>('SELECT * FROM field_catalog ORDER BY sort_order, label');
      this.catalogCache = new Map(
        rows.map((r) => [
          r.key,
          {
            key: r.key,
            category: r.category as CatalogEntry['category'],
            label: r.label,
            sensitivity: r.default_sensitivity as Sensitivity,
            neverStore: r.never_store === 1,
            format: r.value_format as CatalogEntry['format'],
            enumValues: JSON.parse(r.enum_values),
            autocomplete: JSON.parse(r.autocomplete),
            synonyms: JSON.parse(r.synonyms),
            builtin: r.is_builtin === 1,
          },
        ]),
      );
    }
    return this.catalogCache;
  }

  private entry(key: string): CatalogEntry {
    const e = this.catalog().get(key);
    if (!e) throw new VaultError('NOT_FOUND', `Unknown detail "${key}".`);
    return e;
  }

  /** Full catalog including blocked entries (so matchers can recognise and refuse them). */
  getCatalog(): CatalogEntry[] {
    return [...this.catalog().values()];
  }

  /** Lookup by HTML autocomplete token, e.g. 'given-name' -> identity.given_name. */
  findByAutocomplete(token: string): CatalogEntry | undefined {
    const t = token.trim().toLowerCase().split(/\s+/).pop() ?? '';
    return this.getCatalog().find((e) => e.autocomplete.includes(t));
  }

  /** Missing-detail flow: "Meal preference isn't in your profile — save it?" for unknown labels. */
  addCustomField(input: CustomFieldInput): CatalogEntry {
    this.key();
    const label = (input.label ?? '').replace(/\s+/g, ' ').trim();
    if (!label || label.length > 80) throw new VaultError('INVALID_INPUT', 'Give the detail a short name.');
    const lower = label.toLowerCase();
    const blocked = this.getCatalog().find((e) => e.neverStore && e.synonyms.some((s) => lower.includes(s)));
    if (blocked) throw new VaultError('NEVER_STORE', `Sightline never stores ${blocked.label.toLowerCase()}s.`);
    const slug = slugify(label);
    if (!slug) throw new VaultError('INVALID_INPUT', 'Give the detail a short name.');
    const key = `custom.${slug}`;
    const existing = this.catalog().get(key);
    if (existing) return existing;
    const category = input.category ?? 'custom';
    if (!['identity', 'contact', 'address', 'travel', 'emergency', 'custom'].includes(category))
      throw new VaultError('INVALID_INPUT', 'Invalid category.');
    const synonyms = [lower, ...(input.synonyms ?? []).map((s) => s.toLowerCase().trim()).filter(Boolean)];
    this.run(
      `INSERT INTO field_catalog (key, category, label, default_sensitivity, synonyms, is_builtin, sort_order)
       VALUES (?, ?, ?, ?, ?, 0, 5000)`,
      key, category, label, input.sensitivity === 'sensitive' ? 'sensitive' : 'standard', JSON.stringify([...new Set(synonyms)]),
    );
    this.catalogCache = null;
    return this.entry(key);
  }

  // ── Profiles ────────────────────────────────────────────────────────────
  private insertProfile(id: string, name: string, isDefault: boolean, now: string): void {
    this.run('INSERT INTO profiles (id, display_name, is_default, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      id, name, isDefault ? 1 : 0, now, now);
    this.run('INSERT INTO accessibility_settings (profile_id, updated_at) VALUES (?, ?)', id, now);
  }

  private profileFromRow(r: { id: string; display_name: string; is_default: number; created_at: string; updated_at: string }): Profile {
    return { id: r.id, displayName: r.display_name, isDefault: r.is_default === 1, createdAt: r.created_at, updatedAt: r.updated_at };
  }

  listProfiles(): Profile[] {
    this.key();
    return this.all<any>('SELECT * FROM profiles ORDER BY is_default DESC, created_at').map((r) => this.profileFromRow(r));
  }

  getDefaultProfileId(): string {
    this.key();
    const r = this.get<{ id: string }>('SELECT id FROM profiles WHERE is_default = 1');
    if (!r) throw new VaultError('NOT_INITIALIZED', 'No profile yet.');
    return r.id;
  }

  /** Stretch goal: family member / caregiver-assisted profiles. */
  createProfile(displayName: string): Profile {
    this.key();
    const name = (displayName ?? '').trim();
    if (!name || name.length > 60) throw new VaultError('INVALID_INPUT', 'Give the profile a short name.');
    const id = randomUUID();
    this.tx(() => this.insertProfile(id, name, false, this.nowIso()));
    return this.profileFromRow(this.get<any>('SELECT * FROM profiles WHERE id = ?', id));
  }

  renameProfile(input: { profileId: string; displayName: string }): Profile {
    this.key();
    this.requireProfile(input.profileId);
    const name = (input.displayName ?? '').trim();
    if (!name || name.length > 60) throw new VaultError('INVALID_INPUT', 'Give the profile a short name.');
    this.run('UPDATE profiles SET display_name = ?, updated_at = ? WHERE id = ?', name, this.nowIso(), input.profileId);
    return this.profileFromRow(this.get<any>('SELECT * FROM profiles WHERE id = ?', input.profileId));
  }

  deleteProfile(profileId: string): void {
    this.key();
    this.requireProfile(profileId);
    const count = Number(this.get<{ n: number }>('SELECT COUNT(*) AS n FROM profiles')!.n);
    if (count <= 1) throw new VaultError('INVALID_INPUT', 'You need at least one profile. Use wipe() to delete everything.');
    this.tx(() => {
      const wasDefault = this.get<{ is_default: number }>('SELECT is_default FROM profiles WHERE id = ?', profileId)!.is_default === 1;
      this.run('DELETE FROM profiles WHERE id = ?', profileId);
      if (wasDefault) this.run('UPDATE profiles SET is_default = 1 WHERE id = (SELECT id FROM profiles ORDER BY created_at LIMIT 1)');
    });
  }

  // ── Profile details ─────────────────────────────────────────────────────
  private fieldRow(profileId: string, key: string): FieldRow | undefined {
    return this.get<FieldRow>(
      'SELECT field_key, value_enc, sensitivity, source, updated_at FROM profile_fields WHERE profile_id = ? AND field_key = ?',
      profileId, key,
    );
  }

  private decryptField(profileId: string, row: FieldRow): string {
    return decryptString(this.key(), toBuffer(row.value_enc), aad.field(profileId, row.field_key));
  }

  private toDisplay(profileId: string, row: FieldRow): DisplayField {
    const e = this.entry(row.field_key);
    const value = this.decryptField(profileId, row);
    const masked = row.sensitivity === 'sensitive';
    return {
      key: row.field_key, label: e.label, category: e.category, sensitivity: row.sensitivity, format: e.format,
      display: masked ? maskValue(value) : value, masked, source: row.source, updatedAt: row.updated_at,
    };
  }

  setField(input: SetFieldInput): DisplayField {
    const dek = this.key();
    this.requireProfile(input.profileId);
    const e = this.entry(input.key);
    if (e.neverStore) throw new VaultError('NEVER_STORE', `Sightline never stores your ${e.label.toLowerCase()}. You'll enter it yourself.`);
    const value = normalizeValue(e, input.value);
    const sensitivity: Sensitivity = e.sensitivity === 'sensitive' || input.sensitivity === 'sensitive' ? 'sensitive' : 'standard';
    const source = input.source ?? 'typed';
    const now = this.nowIso();
    this.run(
      `INSERT INTO profile_fields (profile_id, field_key, value_enc, sensitivity, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(profile_id, field_key) DO UPDATE SET value_enc = excluded.value_enc,
         sensitivity = excluded.sensitivity, source = excluded.source, updated_at = excluded.updated_at`,
      input.profileId, e.key, encrypt(dek, value, aad.field(input.profileId, e.key)), sensitivity, source, now, now,
    );
    this.run('UPDATE profiles SET updated_at = ? WHERE id = ?', now, input.profileId);
    this.log({ profileId: input.profileId, stage: 'vault', importance: 'detail', fieldKey: e.key, message: `Saved your ${e.label.toLowerCase()}.` });
    return this.toDisplay(input.profileId, this.fieldRow(input.profileId, e.key)!);
  }

  deleteField(input: { profileId: string; key: string }): void {
    this.key();
    const res = this.run('DELETE FROM profile_fields WHERE profile_id = ? AND field_key = ?', input.profileId, input.key);
    if (!Number(res.changes)) throw new VaultError('NOT_FOUND', 'That detail is not in the profile.');
    this.log({ profileId: input.profileId, stage: 'vault', importance: 'detail', fieldKey: input.key, message: `Removed your ${this.entry(input.key).label.toLowerCase()}.` });
  }

  listFields(profileId: string): DisplayField[] {
    this.key();
    this.requireProfile(profileId);
    const order = [...this.catalog().keys()];
    return this.all<FieldRow>('SELECT field_key, value_enc, sensitivity, source, updated_at FROM profile_fields WHERE profile_id = ?', profileId)
      .map((r) => this.toDisplay(profileId, r))
      .sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  }

  /**
   * Explicit "show me my passport number" on the Profile screen. Logged.
   * Sensitive details need reauthenticate() in the last ~60 s (REAUTH_REQUIRED otherwise).
   */
  revealField(input: { profileId: string; key: string }): string {
    this.key();
    const row = this.fieldRow(input.profileId, input.key);
    if (!row) throw new VaultError('NOT_FOUND', 'That detail is not in the profile.');
    if (row.sensitivity === 'sensitive') this.requireRecentAuth(`show your ${this.entry(input.key).label.toLowerCase()}`);
    const value = this.decryptField(input.profileId, row);
    if (row.sensitivity === 'sensitive')
      this.log({ profileId: input.profileId, stage: 'vault', importance: 'key', fieldKey: input.key, message: `Showed your ${this.entry(input.key).label.toLowerCase()} on screen.` });
    return value;
  }

  /** What the AI layer may see: which details exist, never their values. */
  describeProfileForAI(profileId: string): AiFieldDescriptor[] {
    this.key();
    this.requireProfile(profileId);
    const have = new Map(
      this.all<{ field_key: string; sensitivity: Sensitivity }>('SELECT field_key, sensitivity FROM profile_fields WHERE profile_id = ?', profileId)
        .map((r) => [r.field_key, r.sensitivity]),
    );
    return this.getCatalog().map((e) => ({
      key: e.key, label: e.label, category: e.category, sensitivity: have.get(e.key) ?? e.sensitivity, format: e.format,
      enumValues: e.enumValues, autocomplete: e.autocomplete, synonyms: e.synonyms, hasValue: have.has(e.key),
    }));
  }

  // ── Approved sites (stored encrypted; looked up by HMAC blind index) ──────
  private originIndex(origin: string): string {
    this.key();
    return blindIndex(this.indexKey!, origin);
  }

  private decodeSite(r: SiteRow): Site {
    const json = decryptString(this.key(), toBuffer(r.site_enc), aad.site(r.profile_id, r.origin_index));
    const d = JSON.parse(json) as { scheme: ParsedSite['scheme']; host: string; port: string; displayName: string | null };
    return {
      id: r.id, profileId: r.profile_id, scheme: d.scheme, host: d.host, port: d.port,
      origin: `${d.scheme}://${d.host}${d.port ? `:${d.port}` : ''}`, displayName: d.displayName,
      includeSubdomains: r.include_subdomains === 1, approvedAt: r.approved_at, lastUsedAt: r.last_used_at, revokedAt: r.revoked_at,
    };
  }

  private siteToPublic(s: Site): ApprovedSite {
    return {
      id: s.id, profileId: s.profileId, origin: s.origin, host: s.host, includeSubdomains: s.includeSubdomains,
      displayName: s.displayName, approvedAt: s.approvedAt, lastUsedAt: s.lastUsedAt, revokedAt: s.revokedAt,
    };
  }

  private sitesFor(profileId: string): Site[] {
    return this.all<SiteRow>('SELECT * FROM approved_sites WHERE profile_id = ?', profileId).map((r) => this.decodeSite(r));
  }

  /** Insert or update an approved site. Returns its id. */
  private upsertSite(profileId: string, s: ParsedSite, includeSubdomains: boolean, displayName: string | null, now: string): number {
    const index = this.originIndex(s.origin);
    const existing = this.get<SiteRow>('SELECT * FROM approved_sites WHERE profile_id = ? AND origin_index = ?', profileId, index);
    const name = displayName ?? (existing ? this.decodeSite(existing).displayName : null);
    const enc = encrypt(this.key(), JSON.stringify({ scheme: s.scheme, host: s.host, port: s.port, displayName: name }), aad.site(profileId, index));
    if (existing) {
      this.run('UPDATE approved_sites SET site_enc = ?, include_subdomains = ?, approved_at = ?, revoked_at = NULL WHERE id = ?',
        enc, includeSubdomains ? 1 : 0, now, existing.id);
      return existing.id;
    }
    return Number(this.run(
      'INSERT INTO approved_sites (profile_id, origin_index, site_enc, include_subdomains, approved_at) VALUES (?, ?, ?, ?, ?)',
      profileId, index, enc, includeSubdomains ? 1 : 0, now,
    ).lastInsertRowid);
  }

  listSites(profileId: string): ApprovedSite[] {
    this.key();
    return this.sitesFor(profileId)
      .sort((a, b) => Number(!!a.revokedAt) - Number(!!b.revokedAt) || a.host.localeCompare(b.host))
      .map((s) => this.siteToPublic(s));
  }

  approveSite(input: { profileId: string; url: string; includeSubdomains?: boolean; displayName?: string }): ApprovedSite {
    this.key();
    this.requireProfile(input.profileId);
    const s = parseSite(input.url);
    if (!s) throw new VaultError('INVALID_INPUT', 'That is not a website address.');
    if (!isSecureEnough(s)) throw new VaultError('INVALID_INPUT', 'Only secure (https) websites can be approved.');
    const id = this.upsertSite(input.profileId, s, !!input.includeSubdomains, input.displayName?.trim().slice(0, 80) || null, this.nowIso());
    const site = this.decodeSite(this.get<SiteRow>('SELECT * FROM approved_sites WHERE id = ?', id)!);
    this.log({ profileId: input.profileId, stage: 'vault', importance: 'key', message: `Approved ${site.displayName ?? s.host} for filling.` });
    return this.siteToPublic(site);
  }

  revokeSite(siteId: number): void {
    this.key();
    const r = this.get<SiteRow>('SELECT * FROM approved_sites WHERE id = ?', siteId);
    if (!r) throw new VaultError('NOT_FOUND', 'Site not found.');
    const site = this.decodeSite(r);
    this.run('UPDATE approved_sites SET revoked_at = ? WHERE id = ?', this.nowIso(), siteId);
    this.log({ profileId: r.profile_id, stage: 'vault', importance: 'key', message: `Removed ${site.displayName ?? site.host} from approved sites.` });
  }

  checkSite(input: { profileId: string; url: string }): SiteCheck {
    this.key();
    this.requireProfile(input.profileId);
    const s = parseSite(input.url);
    if (!s) return { status: 'invalid', host: '', origin: '', explanation: 'This is not a normal website, so I won\'t fill anything here.' };
    const all = this.sitesFor(input.profileId);
    const active = all.filter((r) => !r.revokedAt);
    const hit = active.find((r) => r.scheme === s.scheme && r.port === s.port && hostMatches(s.host, r.host, r.includeSubdomains));
    const base = { host: s.host, origin: s.origin };
    if (hit && isSecureEnough(s))
      return { ...base, status: 'approved', site: this.siteToPublic(hit), explanation: `${hit.displayName ?? s.host} is on your approved list.` };
    const imitated = active.find((r) => looksLike(s.host, r.host));
    if (imitated)
      return { ...base, status: 'lookalike', resembles: imitated.displayName ?? imitated.host,
        explanation: `Careful: ${s.host} looks like ${imitated.displayName ?? imitated.host}, but it is a different website. I won't fill anything here.` };
    if (all.some((r) => r.revokedAt && r.host === s.host))
      return { ...base, status: 'revoked', explanation: `You removed ${s.host} from your approved sites, so I won't fill anything here.` };
    if (!isSecureEnough(s))
      return { ...base, status: 'insecure', explanation: `${s.host} is not using a secure connection, so I won't fill anything here.` };
    return { ...base, status: 'unknown', explanation: `I haven't been approved to fill on ${s.host}. Would you like to approve it?` };
  }

  // ── Fill sessions ───────────────────────────────────────────────────────
  private sessionFromRow(r: SessionRow): FillSession {
    const origin = decryptString(this.key(), toBuffer(r.origin_enc), aad.sessionOrigin(r.id));
    return {
      id: r.id, profileId: r.profile_id, origin, host: parseSite(origin)?.host ?? '',
      status: r.status, blockReason: r.block_reason, startedAt: r.started_at, endedAt: r.ended_at,
    };
  }

  private sessionRow(sessionId: string): SessionRow {
    const r = this.get<SessionRow>('SELECT * FROM fill_sessions WHERE id = ?', sessionId);
    if (!r) throw new VaultError('NOT_FOUND', 'Session not found.');
    return r;
  }

  /** Active session on a still-approved site, or throw. */
  private activeSession(sessionId: string): SessionRow {
    const r = this.sessionRow(sessionId);
    if (r.status === 'blocked') throw new VaultError('SITE_NOT_APPROVED', 'Filling is blocked on this website.');
    if (r.status !== 'active') throw new VaultError('SESSION_CLOSED', 'This form session has ended.');
    const site = r.site_id ? this.get<SiteRow>('SELECT revoked_at FROM approved_sites WHERE id = ?', r.site_id) : undefined;
    if (!site || site.revoked_at) throw new VaultError('SITE_NOT_APPROVED', 'This website is no longer approved.');
    return r;
  }

  /** Called by main when the browser bridge reports a form on a page. */
  startSession(input: { profileId: string; url: string; pageTitle?: string }): StartSessionResult {
    const dek = this.key();
    const check = this.checkSite(input);
    const id = randomUUID();
    const now = this.nowIso();
    const approved = check.status === 'approved';
    this.tx(() => {
      this.run(
        `INSERT INTO fill_sessions (id, profile_id, site_id, origin_enc, page_title_enc, status, block_reason, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        id, input.profileId, approved ? check.site!.id : null, encrypt(dek, check.origin, aad.sessionOrigin(id)),
        input.pageTitle ? encrypt(dek, input.pageTitle.slice(0, 300), aad.title(id)) : null,
        approved ? 'active' : 'blocked', approved ? null : check.status, now,
      );
      if (approved) this.run('UPDATE approved_sites SET last_used_at = ? WHERE id = ?', now, check.site!.id);
    });
    if (!approved) this.log({ profileId: input.profileId, sessionId: id, stage: 'blocked', importance: 'key', message: check.explanation });
    return { session: this.sessionFromRow(this.sessionRow(id)), site: check };
  }

  endSession(input: { sessionId: string; status: Extract<SessionStatus, 'completed' | 'abandoned'> }): FillSession {
    this.key();
    const r = this.sessionRow(input.sessionId);
    if (!['completed', 'abandoned'].includes(input.status)) throw new VaultError('INVALID_INPUT', 'Invalid session status.');
    if (r.status === 'active') this.run('UPDATE fill_sessions SET status = ?, ended_at = ? WHERE id = ?', input.status, this.nowIso(), r.id);
    return this.sessionFromRow(this.sessionRow(r.id));
  }

  getSessionPageTitle(sessionId: string): string | null {
    const dek = this.key();
    const r = this.get<{ page_title_enc: Uint8Array | null }>('SELECT page_title_enc FROM fill_sessions WHERE id = ?', sessionId);
    return r?.page_title_enc ? decryptString(dek, toBuffer(r.page_title_enc), aad.title(sessionId)) : null;
  }

  /** "I can fill First name: Priya … your passport number needs separate approval." */
  previewFill(input: { sessionId: string; fieldKeys: string[] }): FillPreviewItem[] {
    this.key();
    const sess = this.sessionRow(input.sessionId);
    return [...new Set(input.fieldKeys ?? [])].map((key) => {
      const e = this.entry(key);
      const row = e.neverStore ? undefined : this.fieldRow(sess.profile_id, key);
      const sensitivity = row?.sensitivity ?? e.sensitivity;
      let display: string | null = null;
      if (row) {
        const v = this.decryptField(sess.profile_id, row);
        display = sensitivity === 'sensitive' ? maskValue(v) : v;
      }
      return { key, label: e.label, sensitivity, hasValue: !!row, display, requiresSeparateApproval: sensitivity === 'sensitive' };
    });
  }

  private approvalFromRow(r: ApprovalRow): Approval {
    return {
      id: r.id, sessionId: r.session_id, kind: r.kind, fieldKeys: JSON.parse(r.field_keys), decision: r.decision,
      method: r.method, createdAt: r.created_at, expiresAt: r.expires_at, consumedAt: r.consumed_at,
    };
  }

  private effectiveSensitivity(profileId: string, key: string): Sensitivity {
    return this.fieldRow(profileId, key)?.sensitivity ?? this.entry(key).sensitivity;
  }

  /** Record the user's yes/no. Called from the approval screen / voice command. */
  recordApproval(input: RecordApprovalInput): Approval {
    this.key();
    const sess = this.activeSession(input.sessionId);
    const keys = [...new Set(input.fieldKeys ?? [])];
    keys.forEach((k) => {
      if (this.entry(k).neverStore) throw new VaultError('NEVER_STORE', `${this.entry(k).label} is always entered by you.`);
    });
    if (!['voice', 'keyboard', 'tap'].includes(input.method)) throw new VaultError('INVALID_INPUT', 'Invalid approval method.');
    if (!['approved', 'denied'].includes(input.decision)) throw new VaultError('INVALID_INPUT', 'Invalid decision.');

    switch (input.kind) {
      case 'fill_batch': {
        if (!keys.length) throw new VaultError('INVALID_INPUT', 'Say which details to fill.');
        const sensitive = keys.filter((k) => this.effectiveSensitivity(sess.profile_id, k) === 'sensitive');
        if (sensitive.length)
          throw new VaultError('INVALID_INPUT', `Sensitive details need their own approval: ${sensitive.map((k) => this.entry(k).label).join(', ')}.`);
        break;
      }
      case 'sensitive_field':
        if (keys.length !== 1 || this.effectiveSensitivity(sess.profile_id, keys[0]) !== 'sensitive')
          throw new VaultError('INVALID_INPUT', 'A sensitive approval covers exactly one sensitive detail.');
        break;
      case 'final_action':
        if (keys.length) throw new VaultError('INVALID_INPUT', 'A final-action approval does not take details.');
        break;
      case 'save_detail':
        if (!keys.length) throw new VaultError('INVALID_INPUT', 'Say which details to save.');
        break;
      default:
        throw new VaultError('INVALID_INPUT', 'Unknown approval kind.');
    }

    const id = randomUUID();
    const now = this.nowIso();
    this.run(
      `INSERT INTO approvals (id, session_id, kind, field_keys, decision, method, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      id, sess.id, input.kind, JSON.stringify(keys), input.decision, input.method, now, this.nowIso(APPROVAL_TTL_MS[input.kind]),
    );
    const labels = keys.map((k) => this.entry(k).label.toLowerCase());
    const yes = input.decision === 'approved';
    const what =
      input.kind === 'fill_batch' ? `filling ${keys.length} detail${keys.length === 1 ? '' : 's'}`
      : input.kind === 'sensitive_field' ? `entering your ${labels[0]}`
      : input.kind === 'final_action' ? 'the final step on this page'
      : `saving your ${labels.join(', ')}`;
    this.log({ profileId: sess.profile_id, sessionId: sess.id, stage: input.kind === 'final_action' ? 'final_action' : 'approval',
      importance: 'key', message: yes ? `You approved ${what}.` : `You declined ${what}.` });
    return this.approvalFromRow(this.get<ApprovalRow>('SELECT * FROM approvals WHERE id = ?', id)!);
  }

  /**
   * THE ONLY way a stored value leaves the vault for a website.
   * Main process -> browser bridge. Never expose over renderer IPC.
   */
  revealForFill(input: RevealForFillInput): RevealForFillResult {
    const dek = this.key();
    const sess = this.activeSession(input.sessionId);
    const e = this.entry(input.fieldKey);
    if (e.neverStore) throw new VaultError('NEVER_STORE', `${e.label} is always entered by you.`);
    const a = this.get<ApprovalRow>('SELECT * FROM approvals WHERE id = ?', input.approvalId);
    if (!a || a.session_id !== sess.id) throw new VaultError('APPROVAL_REQUIRED', 'Ask the user before filling.');
    if (a.decision !== 'approved') throw new VaultError('APPROVAL_DENIED', 'The user declined this.');
    if (a.expires_at <= this.nowIso()) throw new VaultError('APPROVAL_EXPIRED', 'That approval has expired. Ask again.');
    if (!['fill_batch', 'sensitive_field'].includes(a.kind) || !JSON.parse(a.field_keys).includes(e.key))
      throw new VaultError('APPROVAL_REQUIRED', `The user has not approved filling ${e.label.toLowerCase()}.`);
    const row = this.fieldRow(sess.profile_id, e.key);
    if (!row) throw new VaultError('NOT_FOUND', `${e.label} is not in the profile yet.`);
    if (row.sensitivity === 'sensitive') {
      if (a.kind !== 'sensitive_field') throw new VaultError('APPROVAL_REQUIRED', `${e.label} needs its own approval.`);
      if (a.consumed_at) throw new VaultError('APPROVAL_USED', 'That approval was already used. Ask again.');
    }
    const pageFieldRef = String(input.pageFieldRef ?? '').slice(0, 500);
    if (!pageFieldRef) throw new VaultError('INVALID_INPUT', 'pageFieldRef is required.');
    const value = this.decryptField(sess.profile_id, row);
    const now = this.nowIso();

    const fillId = this.tx(() => {
      if (row.sensitivity === 'sensitive') {
        const r = this.run('UPDATE approvals SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL', now, a.id);
        if (!Number(r.changes)) throw new VaultError('APPROVAL_USED', 'That approval was already used. Ask again.');
      }
      const res = this.run(
        `INSERT INTO fills (session_id, approval_id, field_key, page_field_ref, page_label, previous_value_enc, status, revealed_at)
         VALUES (?, ?, ?, ?, ?, ?, 'revealed', ?)`,
        sess.id, a.id, e.key, pageFieldRef, input.pageLabel?.slice(0, 300) ?? null,
        input.previousValue ? encrypt(dek, input.previousValue, aad.prev(sess.id, pageFieldRef, now)) : null, now,
      );
      return Number(res.lastInsertRowid);
    });
    const shown = row.sensitivity === 'sensitive' ? maskValue(value) : value;
    this.log({ profileId: sess.profile_id, sessionId: sess.id, stage: 'fill', importance: 'detail', fieldKey: e.key,
      message: `Filling ${e.label.toLowerCase()}: ${shown}.` });
    return { fillId, value };
  }

  private fillRow(fillId: number) {
    const r = this.get<{
      id: number; session_id: string; field_key: string; page_field_ref: string; page_label: string | null;
      previous_value_enc: Uint8Array | null; status: string; revealed_at: string;
    }>('SELECT * FROM fills WHERE id = ?', fillId);
    if (!r) throw new VaultError('NOT_FOUND', 'Fill not found.');
    return r;
  }

  /** Browser bridge read the field back: did the website accept the value? */
  markFillResult(input: { fillId: number; accepted: boolean; error?: string }): void {
    this.key();
    const f = this.fillRow(input.fillId);
    if (f.status !== 'revealed') throw new VaultError('INVALID_INPUT', 'This fill has already been confirmed or undone.');
    const sess = this.sessionRow(f.session_id);
    this.run('UPDATE fills SET status = ?, error = ?, completed_at = ? WHERE id = ?',
      input.accepted ? 'verified' : 'rejected', input.accepted ? null : (input.error ?? 'Value not accepted').slice(0, 500), this.nowIso(), f.id);
    const label = this.entry(f.field_key).label;
    this.log({ profileId: sess.profile_id, sessionId: sess.id, stage: 'verify', importance: input.accepted ? 'detail' : 'key', fieldKey: f.field_key,
      message: input.accepted ? `${label} filled and confirmed.` : `The website did not accept your ${label.toLowerCase()}.${input.error ? ` It says: ${input.error}` : ''}` });
  }

  /** Returns the page's previous value so the bridge can restore it. */
  undoFill(fillId: number): { pageFieldRef: string; previousValue: string } {
    const dek = this.key();
    const f = this.fillRow(fillId);
    this.activeSession(f.session_id);
    if (f.status === 'undone') throw new VaultError('INVALID_INPUT', 'Already undone.');
    const previousValue = f.previous_value_enc
      ? decryptString(dek, toBuffer(f.previous_value_enc), aad.prev(f.session_id, f.page_field_ref, f.revealed_at))
      : '';
    this.run("UPDATE fills SET status = 'undone', undone_at = ? WHERE id = ?", this.nowIso(), f.id);
    const sess = this.sessionRow(f.session_id);
    this.log({ profileId: sess.profile_id, sessionId: sess.id, stage: 'undo', importance: 'key', fieldKey: f.field_key,
      message: `Undid ${this.entry(f.field_key).label.toLowerCase()}.` });
    return { pageFieldRef: f.page_field_ref, previousValue };
  }

  /** "Here's everything I entered" — latest fill per page field. */
  sessionSummary(sessionId: string): FillRecord[] {
    this.key();
    const sess = this.sessionRow(sessionId);
    const rows = this.all<{
      id: number; field_key: string; page_field_ref: string; page_label: string | null; status: FillRecord['status'];
      error: string | null; revealed_at: string; completed_at: string | null;
    }>(`SELECT * FROM fills WHERE session_id = ? AND id IN (SELECT MAX(id) FROM fills WHERE session_id = ? GROUP BY page_field_ref)
        ORDER BY id`, sessionId, sessionId);
    return rows.map((r) => {
      const e = this.entry(r.field_key);
      const fr = this.fieldRow(sess.profile_id, r.field_key);
      const sensitivity = fr?.sensitivity ?? e.sensitivity;
      const v = fr ? this.decryptField(sess.profile_id, fr) : null;
      return {
        id: r.id, fieldKey: r.field_key, label: e.label, pageFieldRef: r.page_field_ref, pageLabel: r.page_label, sensitivity,
        display: v === null ? null : sensitivity === 'sensitive' ? maskValue(v) : v,
        status: r.status, error: r.error, revealedAt: r.revealed_at, completedAt: r.completed_at,
      };
    });
  }

  // ── Activity log ────────────────────────────────────────────────────────
  /**
   * Append to the on-device activity log. The vault already logs approval,
   * fill, verify, undo, blocked and vault events itself; the backend logs the
   * rest (detect, read, match, missing, explain, compare, stop, error).
   * Sensitive values that slip into a message are masked automatically.
   */
  log(input: LogInput): ActivityEntry {
    const dek = this.key();
    let profileId = input.profileId ?? null;
    if (!profileId && input.sessionId) profileId = this.sessionRow(input.sessionId).profile_id;
    if (!profileId) profileId = this.get<{ id: string }>('SELECT id FROM profiles WHERE is_default = 1')?.id ?? null;
    let message = String(input.message ?? '').slice(0, 2000);
    if (profileId) {
      // Scrub every sensitive value for this profile, not just input.fieldKey.
      for (const r of this.all<FieldRow>("SELECT field_key, value_enc, sensitivity, source, updated_at FROM profile_fields WHERE profile_id = ? AND sensitivity = 'sensitive'", profileId)) {
        const v = this.decryptField(profileId, r);
        if (v.length >= 4 && message.includes(v)) message = message.split(v).join(maskValue(v));
      }
    }
    const ts = this.nowIso();
    const importance = input.importance ?? 'detail';
    const res = this.run(
      'INSERT INTO activity_log (profile_id, session_id, ts, stage, importance, field_key, message_enc) VALUES (?, ?, ?, ?, ?, ?, ?)',
      profileId, input.sessionId ?? null, ts, input.stage, importance, input.fieldKey ?? null, encrypt(dek, message, aad.log(ts, input.stage)),
    );
    return { id: Number(res.lastInsertRowid), ts, stage: input.stage, importance, sessionId: input.sessionId ?? null, fieldKey: input.fieldKey ?? null, message };
  }

  /** Newest first. Use for "replay", the activity screen and narration catch-up. */
  listActivity(query: ActivityQuery = {}): ActivityEntry[] {
    const dek = this.key();
    const where: string[] = [];
    const params: SqlParam[] = [];
    if (query.profileId) { where.push('profile_id = ?'); params.push(query.profileId); }
    if (query.sessionId) { where.push('session_id = ?'); params.push(query.sessionId); }
    if (query.importance === 'key') where.push("importance = 'key'");
    if (query.before) { where.push('ts < ?'); params.push(query.before); }
    const limit = Math.min(Math.max(Number(query.limit) || 100, 1), 1000);
    const rows = this.all<{ id: number; ts: string; stage: any; importance: any; session_id: string | null; field_key: string | null; message_enc: Uint8Array }>(
      `SELECT * FROM activity_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ${limit}`, ...params,
    );
    return rows.map((r) => ({
      id: r.id, ts: r.ts, stage: r.stage, importance: r.importance, sessionId: r.session_id, fieldKey: r.field_key,
      message: decryptString(dek, toBuffer(r.message_enc), aad.log(r.ts, r.stage)),
    }));
  }

  clearActivity(input: { profileId: string }): void {
    this.key();
    this.run('DELETE FROM activity_log WHERE profile_id = ?', input.profileId);
  }

  /** Housekeeping; call on app start. */
  pruneActivity(olderThanDays = 30): number {
    this.key();
    const cutoff = this.nowIso(-olderThanDays * 86_400_000);
    return Number(this.run('DELETE FROM activity_log WHERE ts < ?', cutoff).changes);
  }

  // ── Accessibility settings ──────────────────────────────────────────────
  getSettings(profileId: string): AccessibilitySettings {
    this.key();
    this.requireProfile(profileId);
    const r = this.get<any>('SELECT * FROM accessibility_settings WHERE profile_id = ?', profileId)!;
    return {
      fontScale: r.font_scale, contrast: r.contrast, voiceRate: r.voice_rate, voiceName: r.voice_name,
      narrationLevel: r.narration_level, responseLength: r.response_length, language: r.language,
    };
  }

  updateSettings(input: { profileId: string; patch: Partial<AccessibilitySettings> }): AccessibilitySettings {
    this.key();
    const merged = { ...this.getSettings(input.profileId), ...(input.patch ?? {}) };
    this.run(
      `UPDATE accessibility_settings SET font_scale = ?, contrast = ?, voice_rate = ?, voice_name = ?, narration_level = ?,
         response_length = ?, language = ?, updated_at = ? WHERE profile_id = ?`,
      Number(merged.fontScale), String(merged.contrast), Number(merged.voiceRate), merged.voiceName ?? null,
      String(merged.narrationLevel), String(merged.responseLength), String(merged.language).slice(0, 20), this.nowIso(), input.profileId,
    );
    return this.getSettings(input.profileId);
  }

  // ── Backup / restore / wipe ─────────────────────────────────────────────
  /** Passphrase-encrypted JSON. Excludes sessions and the activity log. */
  async exportBackup(passphrase: string): Promise<string> {
    this.key();
    this.requireRecentAuth('export a backup');
    if (typeof passphrase !== 'string' || passphrase.length < 8)
      throw new VaultError('INVALID_INPUT', 'Use a backup passphrase of at least 8 characters.');
    const payload = {
      customCatalog: this.getCatalog().filter((e) => !e.builtin),
      profiles: this.listProfiles().map((p) => ({
        ...p,
        settings: this.getSettings(p.id),
        fields: this.all<FieldRow>('SELECT field_key, value_enc, sensitivity, source, updated_at FROM profile_fields WHERE profile_id = ?', p.id)
          .map((r) => ({ key: r.field_key, value: this.decryptField(p.id, r), sensitivity: r.sensitivity, source: r.source })),
        sites: this.listSites(p.id).filter((s) => !s.revokedAt).map((s) => ({ origin: s.origin, includeSubdomains: s.includeSubdomains, displayName: s.displayName })),
      })),
    };
    const salt = randomBytes(16);
    const k = await scrypt(passphrase, salt, this.kdf);
    const data = encrypt(k, JSON.stringify(payload), aad.backup);
    zero(k);
    this.log({ stage: 'vault', importance: 'key', message: 'You exported an encrypted backup of your profile.' });
    return JSON.stringify({ format: BACKUP_FORMAT, version: 1, exportedAt: this.nowIso(), kdf: this.kdf, salt: salt.toString('base64'), data: data.toString('base64') });
  }

  /** Replaces all profiles with the backup's contents. Vault must be set up and unlocked. */
  async importBackup(input: { backup: string; passphrase: string }): Promise<void> {
    const dek = this.key();
    const notBackup = () => new VaultError('BACKUP_INVALID', 'That is not a Sightline backup file.');
    if (typeof input.backup !== 'string' || input.backup.length > MAX_BACKUP_BYTES) throw notBackup();
    let env: any;
    try {
      env = JSON.parse(input.backup);
    } catch {
      throw notBackup();
    }
    if (env?.format !== BACKUP_FORMAT || env.version !== 1) throw notBackup();
    // The file chooses its own scrypt cost; refuse anything that could freeze the app.
    const kdf = checkKdf(env.kdf);
    const salt = typeof env.salt === 'string' ? Buffer.from(env.salt, 'base64') : Buffer.alloc(0);
    if (!kdf || salt.length < 16 || salt.length > 64 || typeof env.data !== 'string') throw notBackup();
    const k = await scrypt(String(input.passphrase ?? ''), salt, kdf);
    let payload: any;
    try {
      payload = JSON.parse(decryptString(k, Buffer.from(env.data, 'base64'), aad.backup));
    } catch {
      throw new VaultError('BACKUP_INVALID', 'Wrong backup passphrase, or the file is damaged.');
    } finally {
      zero(k);
    }
    validateBackupPayload(payload);
    const now = this.nowIso();
    this.tx(() => {
      for (const c of payload.customCatalog ?? []) {
        if (!String(c.key).startsWith('custom.')) continue;
        this.run(
          `INSERT OR IGNORE INTO field_catalog (key, category, label, default_sensitivity, synonyms, is_builtin, sort_order) VALUES (?, ?, ?, ?, ?, 0, 5000)`,
          c.key, c.category, c.label, c.sensitivity === 'sensitive' ? 'sensitive' : 'standard', JSON.stringify(c.synonyms ?? []),
        );
      }
      this.catalogCache = null;
      this.run('DELETE FROM profiles');
      const profiles: any[] = payload.profiles ?? [];
      profiles.forEach((p, i) => {
        const isDefault = p.isDefault === true || (i === 0 && !profiles.some((x) => x.isDefault === true));
        this.insertProfile(p.id, String(p.displayName), isDefault, now);
        for (const f of p.fields ?? []) {
          const e = this.entry(f.key);
          const sens = e.sensitivity === 'sensitive' || f.sensitivity === 'sensitive' ? 'sensitive' : 'standard';
          this.run(
            `INSERT INTO profile_fields (profile_id, field_key, value_enc, sensitivity, source, created_at, updated_at) VALUES (?, ?, ?, ?, 'import', ?, ?)`,
            p.id, e.key, encrypt(dek, normalizeValue(e, f.value), aad.field(p.id, e.key)), sens, now, now,
          );
        }
        for (const site of p.sites ?? []) {
          const ps = parseSite(site.origin);
          if (!ps || !isSecureEnough(ps)) continue;
          this.upsertSite(p.id, ps, !!site.includeSubdomains, site.displayName ?? null, now);
        }
      });
    });
    for (const p of payload.profiles ?? []) if (p.settings) this.updateSettings({ profileId: p.id, patch: p.settings });
    this.log({ stage: 'vault', importance: 'key', message: 'Your profile was restored from a backup.' });
  }

  /** Delete everything (works even when locked — "I forgot my PIN and recovery code"). */
  wipe(input: { confirm: 'DELETE EVERYTHING' }): void {
    if (input?.confirm !== 'DELETE EVERYTHING') throw new VaultError('INVALID_INPUT', 'Confirmation text did not match.');
    this.lock();
    this.tx(() => {
      for (const t of ['activity_log', 'fills', 'approvals', 'fill_sessions', 'approved_sites', 'profile_fields', 'accessibility_settings', 'profiles', 'vault_meta'])
        this.run(`DELETE FROM ${t}`);
      this.run('DELETE FROM field_catalog WHERE is_builtin = 0');
    });
    this.catalogCache = null;
    this.db.exec('VACUUM');
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Shape-check a decrypted backup before touching the database. */
function validateBackupPayload(payload: any): void {
  const bad = (why: string) => new VaultError('BACKUP_INVALID', `The backup file is damaged (${why}).`);
  if (!payload || typeof payload !== 'object') throw bad('no data');
  const profiles = payload.profiles;
  if (!Array.isArray(profiles) || profiles.length < 1 || profiles.length > 20) throw bad('profiles');
  for (const p of profiles) {
    if (typeof p?.id !== 'string' || !UUID_RE.test(p.id)) throw bad('profile id');
    if (typeof p.displayName !== 'string' || !p.displayName.trim() || p.displayName.length > 60) throw bad('profile name');
    if (!Array.isArray(p.fields ?? []) || (p.fields ?? []).length > 500) throw bad('details');
    for (const f of p.fields ?? []) if (typeof f?.key !== 'string' || typeof f.value !== 'string') throw bad('detail');
    if (!Array.isArray(p.sites ?? []) || (p.sites ?? []).length > 500) throw bad('sites');
    for (const site of p.sites ?? []) if (typeof site?.origin !== 'string') throw bad('site');
  }
  const custom = payload.customCatalog ?? [];
  if (!Array.isArray(custom) || custom.length > 500) throw bad('custom details');
  for (const c of custom) {
    if (typeof c?.key !== 'string' || typeof c.label !== 'string' || c.label.length > 80) throw bad('custom detail');
    if (!['identity', 'contact', 'address', 'travel', 'emergency', 'custom'].includes(c.category)) throw bad('custom category');
  }
}
