/**
 * DEV ONLY. An in-memory stand-in for window.sightline so the overlay can be
 * built and tested in a plain browser (`npm run dev`) without Electron.
 *
 * It follows the real vault's rules closely enough to exercise the UI
 * (masked sensitive values, approval kinds, spoken error messages), but it is
 * NOT the vault: no encryption, nothing persists, and the PIN is not hashed.
 * main.tsx only loads it when window.sightline is missing and import.meta.env.DEV is true.
 */
import type {
  AccessibilitySettings, ActivityEntry, ActivityQuery, ActivityStage, Approval, ApprovedSite, CatalogEntry,
  DisplayField, FillPreviewItem, FillRecord, Importance, Profile, RecordApprovalInput, SiteCheck, VaultErrorCode,
  VaultErrorShape, VaultStatus,
} from '@sightline/vault/contracts';
import type { ExecutionReport, FormDetectedPayload, SessionBridge, SightlineWindowApi, VaultBridge } from '../bridge/types';

const fail = (code: VaultErrorCode, message: string, extra: Partial<VaultErrorShape> = {}): never => {
  throw { code, message, ...extra } satisfies VaultErrorShape;
};
const now = () => new Date().toISOString();
const later = (ms: number) => new Date(Date.now() + ms).toISOString();
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2));
const wait = (ms = 120) => new Promise((r) => setTimeout(r, ms));
const mask = (v: string) => '•'.repeat(Math.max(4, v.length - 2)) + v.slice(-2);

type C = Omit<CatalogEntry, 'autocomplete' | 'synonyms' | 'builtin' | 'neverStore' | 'enumValues' | 'format'> &
  Partial<Pick<CatalogEntry, 'format' | 'enumValues' | 'neverStore'>>;
const CATALOG_SEED: C[] = [
  { key: 'identity.title', category: 'identity', label: 'Title', sensitivity: 'standard', format: 'enum', enumValues: ['Mr', 'Ms', 'Mrs', 'Mx', 'Dr'] },
  { key: 'identity.given_name', category: 'identity', label: 'First name', sensitivity: 'standard' },
  { key: 'identity.family_name', category: 'identity', label: 'Last name', sensitivity: 'standard' },
  { key: 'identity.date_of_birth', category: 'identity', label: 'Date of birth', sensitivity: 'standard', format: 'date' },
  { key: 'identity.gender', category: 'identity', label: 'Gender', sensitivity: 'standard', format: 'enum', enumValues: ['Female', 'Male', 'Non-binary', 'Prefer not to say'] },
  { key: 'identity.nationality', category: 'identity', label: 'Nationality', sensitivity: 'standard', format: 'country' },
  { key: 'contact.email', category: 'contact', label: 'Email address', sensitivity: 'standard', format: 'email' },
  { key: 'contact.phone', category: 'contact', label: 'Phone number', sensitivity: 'standard', format: 'tel' },
  { key: 'address.line1', category: 'address', label: 'Address line 1', sensitivity: 'standard' },
  { key: 'address.city', category: 'address', label: 'City', sensitivity: 'standard' },
  { key: 'address.postal_code', category: 'address', label: 'Postal code', sensitivity: 'standard' },
  { key: 'address.country', category: 'address', label: 'Country', sensitivity: 'standard', format: 'country' },
  { key: 'travel.seat_preference', category: 'travel', label: 'Seat preference', sensitivity: 'standard', format: 'enum', enumValues: ['Aisle', 'Window', 'Middle', 'No preference'] },
  { key: 'travel.meal_preference', category: 'travel', label: 'Meal preference', sensitivity: 'standard', format: 'enum', enumValues: ['Vegetarian', 'Non-vegetarian', 'Vegan', 'Jain', 'No meal'] },
  { key: 'travel.assistance_needs', category: 'travel', label: 'Assistance needs', sensitivity: 'standard' },
  { key: 'emergency.name', category: 'emergency', label: 'Emergency contact name', sensitivity: 'standard' },
  { key: 'emergency.phone', category: 'emergency', label: 'Emergency contact phone', sensitivity: 'standard', format: 'tel' },
  { key: 'documents.passport_number', category: 'documents', label: 'Passport number', sensitivity: 'sensitive' },
  { key: 'documents.passport_expiry', category: 'documents', label: 'Passport expiry date', sensitivity: 'sensitive', format: 'date' },
  { key: 'documents.government_id_number', category: 'documents', label: 'Government ID number', sensitivity: 'sensitive' },
  { key: 'blocked.password', category: 'blocked', label: 'Password', sensitivity: 'sensitive', neverStore: true },
  { key: 'blocked.card_number', category: 'blocked', label: 'Card number', sensitivity: 'sensitive', neverStore: true },
];

const DEFAULT_SETTINGS: AccessibilitySettings = {
  fontScale: 1.5, contrast: 'high-dark', voiceRate: 1, voiceName: null, narrationLevel: 'full', responseLength: 'medium', language: 'en-IN',
};

export function createMockSightline(opts: { seed?: boolean } = {}): SightlineWindowApi & { __emitForm(): void; ready: Promise<void> } {
  let pin: string | null = null;
  let unlocked = false;
  let attempts = 0;
  let lockedUntil: string | null = null;
  let autoLockMinutes = 5;
  let deviceUnlockEnabled = false;
  let recovery = '';
  const lockListeners = new Set<() => void>();
  const formListeners = new Set<(p: FormDetectedPayload) => void>();
  const catalog: CatalogEntry[] = CATALOG_SEED.map((c) => ({
    format: 'text', enumValues: [], neverStore: false, autocomplete: [], synonyms: [], builtin: true, ...c,
  }));
  const profiles: Profile[] = [];
  const values = new Map<string, Map<string, { value: string; source: DisplayField['source']; updatedAt: string; sensitivity: DisplayField['sensitivity'] }>>();
  const settings = new Map<string, AccessibilitySettings>();
  const sites: ApprovedSite[] = [];
  const approvals = new Map<string, Approval>();
  const fills = new Map<string, FillRecord[]>();
  const activity: ActivityEntry[] = [];
  let siteId = 1;
  let fillId = 1;
  let activityId = 1;

  const entry = (key: string) => catalog.find((c) => c.key === key) ?? fail('NOT_FOUND', 'That detail is not in your profile.');
  const requireUnlocked = () => { if (!pin) fail('NOT_INITIALIZED', 'Sightline is not set up yet.'); if (!unlocked) fail('LOCKED', 'Sightline is locked. Unlock it to continue.'); };
  const log = (stage: ActivityStage, message: string, importance: Importance = 'key', sessionId: string | null = null, fieldKey: string | null = null) =>
    activity.unshift({ id: activityId++, ts: now(), stage, importance, sessionId, fieldKey, message });
  const status = (): VaultStatus => ({
    initialized: !!pin, unlocked, deviceUnlockAvailable: true, deviceUnlockEnabled, lockedUntil, autoLockMinutes,
  });
  const checkPin = (p: string) => {
    if (typeof p !== 'string' || p.length < 6) fail('INVALID_INPUT', 'Use a PIN or passphrase of at least 6 characters.');
    if (/^(\d)\1+$/.test(p) || p === '123456') fail('INVALID_INPUT', 'That PIN is too easy to guess.');
  };
  const lock = () => { unlocked = false; lockListeners.forEach((cb) => cb()); };
  const display = (profileId: string, key: string): DisplayField | null => {
    const v = values.get(profileId)?.get(key);
    if (!v) return null;
    const e = entry(key);
    const masked = v.sensitivity === 'sensitive';
    return { key, label: e.label, category: e.category, sensitivity: v.sensitivity, format: e.format, display: masked ? mask(v.value) : v.value, masked, source: v.source, updatedAt: v.updatedAt };
  };
  const normalise = (key: string, raw: string): string => {
    const e = entry(key);
    if (e.neverStore) fail('NEVER_STORE', `Sightline never stores your ${e.label.toLowerCase()}. You'll enter this one yourself.`);
    const v = raw.trim();
    if (!v) fail('INVALID_INPUT', `${e.label} cannot be empty. Use deleteField to remove it.`);
    if (e.format === 'date') {
      const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
      const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(v);
      if (iso) return v;
      if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
      fail('INVALID_INPUT', `${e.label} should be a date like 1998-03-14 or 14/03/1998.`);
    }
    if (e.format === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) fail('INVALID_INPUT', `${e.label} does not look like an email address.`);
    if (e.format === 'tel') {
      const t = v.replace(/[\s()-]/g, '');
      if (!/^\+?\d{6,15}$/.test(t)) fail('INVALID_INPUT', `${e.label} should be 6 to 15 digits, optionally starting with +.`);
      return t;
    }
    return v;
  };
  const checkSiteImpl = (profileId: string, url: string): SiteCheck => {
    let u: URL;
    try { u = new URL(url); } catch { return { status: 'invalid', host: '', origin: '', explanation: 'That is not a website address.' }; }
    if (u.protocol !== 'https:') return { status: 'insecure', host: u.host, origin: u.origin, explanation: `${u.host} is not a secure website, so I won't fill anything there.` };
    const site = sites.find((s) => s.profileId === profileId && (s.host === u.host || (s.includeSubdomains && u.host.endsWith(`.${s.host}`))));
    if (site && !site.revokedAt) return { status: 'approved', host: u.host, origin: u.origin, site, explanation: `${site.displayName ?? u.host} is one of your approved websites.` };
    if (site?.revokedAt) return { status: 'revoked', host: u.host, origin: u.origin, site, explanation: `You stopped Sightline from filling on ${u.host}.` };
    const look = sites.find((s) => !s.revokedAt && s.host.replace(/^www\./, '').replace(/[0o]/g, 'o').replace(/[1l]/g, 'l') === u.host.replace(/^www\./, '').replace(/[0o]/g, 'o').replace(/[1l]/g, 'l'));
    if (look) return { status: 'lookalike', host: u.host, origin: u.origin, resembles: look.host, explanation: `Careful. ${u.host} looks like ${look.host} but it is a different website. I won't fill anything here.` };
    return { status: 'unknown', host: u.host, origin: u.origin, explanation: `${u.host} is not on your approved list yet. I can only fill on websites you approve.` };
  };

  // Demo session (concept §9 flight booking).
  const DEMO_URL = 'https://www.skyway-demo.example/booking/passenger';
  let demoSessionId: string | null = null;
  const demoFields = [
    { pageFieldRef: '#firstName', pageLabel: 'First Name*', fieldKey: 'identity.given_name' },
    { pageFieldRef: '#lastName', pageLabel: 'Last Name*', fieldKey: 'identity.family_name' },
    { pageFieldRef: '#dob', pageLabel: 'Date of Birth (DD/MM/YYYY)*', fieldKey: 'identity.date_of_birth' },
    { pageFieldRef: '#mobile', pageLabel: 'Mobile No.*', fieldKey: 'contact.phone' },
    { pageFieldRef: '#email', pageLabel: 'Email ID*', fieldKey: 'contact.email' },
    { pageFieldRef: '#seat', pageLabel: 'Seat preference', fieldKey: 'travel.seat_preference' },
    { pageFieldRef: '#passport', pageLabel: 'Passport No.*', fieldKey: 'documents.passport_number' },
    { pageFieldRef: '#meal', pageLabel: 'Meal', fieldKey: 'travel.meal_preference' },
    { pageFieldRef: '#cardNo', pageLabel: 'Card number', fieldKey: 'blocked.card_number' },
  ];

  const vault: VaultBridge = {
    async status() { await wait(); return status(); },
    async setup({ pin: p, profileName }) {
      await wait(300);
      if (pin) fail('ALREADY_INITIALIZED', 'Sightline is already set up.');
      checkPin(p);
      if (!profileName?.trim()) fail('INVALID_INPUT', 'Give the profile a short name.');
      pin = p; unlocked = true;
      const prof: Profile = { id: uuid(), displayName: profileName.trim(), isDefault: true, createdAt: now(), updatedAt: now() };
      profiles.push(prof); values.set(prof.id, new Map()); settings.set(prof.id, { ...DEFAULT_SETTINGS });
      recovery = Array.from({ length: 5 }, () => Array.from({ length: 5 }, () => 'ABCDEFGHJKMNPQRSTVWXYZ23456789'[Math.floor(Math.random() * 30)]).join('')).join('-');
      log('vault', 'Your Sightline profile was created.');
      return { profileId: prof.id, recoveryCode: recovery };
    },
    async unlockWithPin(p) {
      await wait(300);
      if (!pin) fail('NOT_INITIALIZED', 'Sightline is not set up yet.');
      if (lockedUntil && Date.parse(lockedUntil) > Date.now()) fail('RATE_LIMITED', 'Too many tries. Please wait before trying again.', { retryAt: lockedUntil });
      if (p !== pin) {
        attempts++;
        if (attempts >= 5) { lockedUntil = later(30_000); attempts = 0; fail('RATE_LIMITED', 'Too many tries. Please wait 30 seconds before trying again.', { retryAt: lockedUntil }); }
        fail('BAD_CREDENTIALS', `That PIN didn't work. ${5 - attempts} attempts left before a short wait.`);
      }
      attempts = 0; lockedUntil = null; unlocked = true;
      log('vault', 'Sightline unlocked.', 'detail');
      return status();
    },
    async unlockWithDevice() {
      await wait(300);
      if (!deviceUnlockEnabled) fail('DEVICE_UNLOCK_UNAVAILABLE', 'Device unlock is turned off. Please use your PIN.');
      unlocked = true; return status();
    },
    async recoverWithCode({ recoveryCode, newPin }) {
      await wait(300);
      if (recoveryCode.replace(/[^A-Z0-9]/gi, '').toUpperCase() !== recovery.replace(/-/g, '')) fail('BAD_CREDENTIALS', "That recovery code didn't match.");
      checkPin(newPin); pin = newPin; unlocked = true; return status();
    },
    async changePin({ oldPin, newPin }) { requireUnlocked(); if (oldPin !== pin) fail('BAD_CREDENTIALS', "That current PIN didn't work."); checkPin(newPin); pin = newPin; log('vault', 'Your PIN was changed.'); },
    async setDeviceUnlock(enabled) { requireUnlocked(); deviceUnlockEnabled = enabled; return status(); },
    async setAutoLockMinutes(m) { requireUnlocked(); if (m < 1 || m > 240) fail('INVALID_INPUT', 'Auto-lock must be between 1 and 240 minutes.'); autoLockMinutes = m; return status(); },
    async lock() { lock(); return status(); },

    async listProfiles() { requireUnlocked(); return [...profiles]; },
    async getDefaultProfileId() { requireUnlocked(); return profiles.find((p) => p.isDefault)!.id; },
    async createProfile(name) { requireUnlocked(); const p: Profile = { id: uuid(), displayName: name, isDefault: false, createdAt: now(), updatedAt: now() }; profiles.push(p); values.set(p.id, new Map()); settings.set(p.id, { ...DEFAULT_SETTINGS }); return p; },
    async renameProfile({ profileId, displayName }) { requireUnlocked(); const p = profiles.find((x) => x.id === profileId) ?? fail('NOT_FOUND', 'Profile not found.'); p.displayName = displayName; return p; },
    async deleteProfile() { requireUnlocked(); fail('INVALID_INPUT', 'You need at least one profile. Use wipe() to delete everything.'); },

    async getCatalog() { requireUnlocked(); return catalog.map((c) => ({ ...c })); },
    async addCustomField({ label, category = 'custom', sensitivity = 'standard' }) {
      requireUnlocked();
      if (!label?.trim() || label.length > 80) fail('INVALID_INPUT', 'Give the detail a short name.');
      const e: CatalogEntry = { key: `custom.${label.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`, category, label: label.trim(), sensitivity, neverStore: false, format: 'text', enumValues: [], autocomplete: [], synonyms: [], builtin: false };
      catalog.push(e); return e;
    },
    async listFields(profileId) { requireUnlocked(); await wait(); return [...(values.get(profileId)?.keys() ?? [])].map((k) => display(profileId, k)!); },
    async revealField({ profileId, key }) { requireUnlocked(); const v = values.get(profileId)?.get(key) ?? fail('NOT_FOUND', 'That detail is not in your profile.'); log('vault', `You viewed your ${entry(key).label.toLowerCase()}.`, 'key', null, key); return v.value; },
    async setField({ profileId, key, value, source, sensitivity }) {
      requireUnlocked();
      const e = entry(key);
      const v = normalise(key, value);
      const sens = e.sensitivity === 'sensitive' ? 'sensitive' : sensitivity ?? 'standard';
      values.get(profileId)!.set(key, { value: v, source, updatedAt: now(), sensitivity: sens });
      log('vault', `Saved your ${e.label.toLowerCase()}.`, 'detail', null, key);
      return display(profileId, key)!;
    },
    async deleteField({ profileId, key }) { requireUnlocked(); values.get(profileId)?.delete(key); log('vault', `Deleted your ${entry(key).label.toLowerCase()}.`); },

    async listSites(profileId) { requireUnlocked(); return sites.filter((s) => s.profileId === profileId && !s.revokedAt); },
    async approveSite({ profileId, url, includeSubdomains = false, displayName }) {
      requireUnlocked();
      let u: URL; try { u = new URL(/^https?:\/\//.test(url) ? url : `https://${url}`); } catch { return fail('INVALID_INPUT', 'That is not a website address.'); }
      if (u.protocol !== 'https:') fail('INVALID_INPUT', 'Only secure (https) websites can be approved.');
      const existing = sites.find((s) => s.profileId === profileId && s.host === u.host);
      if (existing) { existing.revokedAt = null; existing.includeSubdomains = includeSubdomains; existing.displayName = displayName ?? existing.displayName; return existing; }
      const s: ApprovedSite = { id: siteId++, profileId, origin: u.origin, host: u.host, includeSubdomains, displayName: displayName ?? null, approvedAt: now(), lastUsedAt: null, revokedAt: null };
      sites.push(s); log('vault', `You approved ${u.host}.`); return s;
    },
    async revokeSite(id) { requireUnlocked(); const s = sites.find((x) => x.id === id) ?? fail('NOT_FOUND', 'Site not found.'); s.revokedAt = now(); log('vault', `Sightline will no longer fill on ${s.host}.`); },
    async checkSite({ profileId, url }) { requireUnlocked(); return checkSiteImpl(profileId, url); },

    async previewFill({ sessionId, fieldKeys }) {
      requireUnlocked();
      if (sessionId !== demoSessionId) fail('SESSION_CLOSED', 'That page has changed. Let me look at it again.');
      const pid = profiles[0].id;
      return fieldKeys.map((key): FillPreviewItem => {
        const e = entry(key); const v = values.get(pid)?.get(key);
        const sens = v?.sensitivity ?? e.sensitivity;
        return { key, label: e.label, sensitivity: sens, hasValue: !!v, display: v ? (sens === 'sensitive' ? mask(v.value) : v.value) : null, requiresSeparateApproval: sens === 'sensitive' };
      });
    },
    async recordApproval(input: RecordApprovalInput) {
      requireUnlocked();
      if (input.sessionId !== demoSessionId) fail('SESSION_CLOSED', 'That page has changed. Let me look at it again.');
      const keys = input.fieldKeys ?? [];
      if (input.kind === 'fill_batch') {
        if (!keys.length) fail('INVALID_INPUT', 'Say which details to fill.');
        const s = keys.filter((k) => entry(k).sensitivity === 'sensitive');
        if (s.length) fail('INVALID_INPUT', `Sensitive details need their own approval: ${s.map((k) => entry(k).label).join(', ')}.`);
      }
      if (input.kind === 'sensitive_field' && (keys.length !== 1 || entry(keys[0]).sensitivity !== 'sensitive')) fail('INVALID_INPUT', 'A sensitive approval covers exactly one sensitive detail.');
      if (input.kind === 'final_action' && keys.length) fail('INVALID_INPUT', 'A final-action approval does not take details.');
      const ttl = { fill_batch: 300_000, sensitive_field: 60_000, final_action: 60_000, save_detail: 300_000 }[input.kind];
      const a: Approval = { id: uuid(), sessionId: input.sessionId, kind: input.kind, fieldKeys: keys, decision: input.decision, method: input.method, createdAt: now(), expiresAt: later(ttl), consumedAt: null };
      approvals.set(a.id, a);
      const labels = keys.map((k) => entry(k).label.toLowerCase());
      const what = input.kind === 'fill_batch' ? `filling ${keys.length} detail${keys.length === 1 ? '' : 's'}` : input.kind === 'sensitive_field' ? `entering your ${labels[0]}` : input.kind === 'final_action' ? 'the final step on this page' : `saving your ${labels.join(', ')}`;
      log(input.kind === 'final_action' ? 'final_action' : 'approval', input.decision === 'approved' ? `You approved ${what}.` : `You declined ${what}.`, 'key', input.sessionId);
      return a;
    },
    async sessionSummary(sessionId) { requireUnlocked(); return [...(fills.get(sessionId) ?? [])]; },

    async listActivity(q: ActivityQuery) {
      requireUnlocked();
      let rows = activity.filter((a) => (!q.importance || a.importance === q.importance) && (!q.sessionId || a.sessionId === q.sessionId) && (!q.before || a.ts < q.before));
      rows = rows.slice(0, q.limit ?? 50);
      return rows;
    },
    async clearActivity() { requireUnlocked(); activity.length = 0; },
    async getSettings(profileId) { requireUnlocked(); return { ...(settings.get(profileId) ?? DEFAULT_SETTINGS) }; },
    async updateSettings({ profileId, patch }) { requireUnlocked(); const s = { ...(settings.get(profileId) ?? DEFAULT_SETTINGS), ...patch }; settings.set(profileId, s); return { ...s }; },

    async exportBackup(passphrase) { requireUnlocked(); if (passphrase.length < 8) fail('INVALID_INPUT', 'Use a backup passphrase of at least 8 characters.'); log('vault', 'You exported a backup.'); return JSON.stringify({ format: 'sightline-backup', mock: true, v: 1, createdAt: now() }, null, 2); },
    async importBackup({ backup, passphrase }) { requireUnlocked(); try { const j = JSON.parse(backup); if (j.format !== 'sightline-backup' || passphrase.length < 8) throw 0; } catch { fail('BACKUP_INVALID', 'Wrong backup passphrase, or the file is damaged.'); } },
    async wipe({ confirm }) { if (confirm !== 'DELETE EVERYTHING') fail('INVALID_INPUT', 'Confirmation text did not match.'); pin = null; unlocked = false; profiles.length = 0; values.clear(); sites.length = 0; activity.length = 0; },

    onLocked(cb) { lockListeners.add(cb); return () => lockListeners.delete(cb); },
  };

  const session: SessionBridge = {
    onFormDetected(cb) { formListeners.add(cb); return () => formListeners.delete(cb); },
    async executeApprovedFills({ sessionId, instructions }) {
      await wait(400);
      const report: ExecutionReport = { filled: [], failed: [], refused: [], narration: '' };
      const pid = profiles[0].id;
      const list = fills.get(sessionId) ?? [];
      for (const ins of instructions) {
        const a = approvals.get(ins.approvalId);
        if (!a || a.decision !== 'approved' || !a.fieldKeys.includes(ins.fieldKey) || Date.parse(a.expiresAt) < Date.now() || (a.kind === 'sensitive_field' && a.consumedAt)) {
          report.refused.push({ fieldKey: ins.fieldKey, pageFieldRef: ins.pageFieldRef, reason: 'That approval has expired. Please approve again.' });
          continue;
        }
        if (a.kind === 'sensitive_field') a.consumedAt = now();
        const v = values.get(pid)?.get(ins.fieldKey);
        const e = entry(ins.fieldKey);
        const rec: FillRecord = { id: fillId++, fieldKey: ins.fieldKey, label: e.label, pageFieldRef: ins.pageFieldRef, pageLabel: ins.pageLabel ?? null, sensitivity: e.sensitivity, display: v ? (e.sensitivity === 'sensitive' ? mask(v.value) : v.value) : null, status: 'verified', error: null, revealedAt: now(), completedAt: now() };
        if (ins.fieldKey === 'contact.phone' && v && v.value.replace(/^\+91/, '').length !== 10) { rec.status = 'rejected'; rec.error = 'The website wants a 10-digit mobile number.'; }
        list.push(rec);
        if (rec.status === 'verified') { report.filled.push({ fieldKey: ins.fieldKey, pageFieldRef: ins.pageFieldRef, fillId: rec.id }); log('fill', `Filled ${e.label.toLowerCase()}.`, 'detail', sessionId, ins.fieldKey); log('verify', `${e.label}: filled and confirmed.`, 'detail', sessionId, ins.fieldKey); }
        else { report.failed.push({ fieldKey: ins.fieldKey, pageFieldRef: ins.pageFieldRef, error: rec.error! }); log('verify', `The website did not accept your ${e.label.toLowerCase()}. ${rec.error}`, 'key', sessionId, ins.fieldKey); }
      }
      fills.set(sessionId, list);
      const parts = [report.filled.length && `Filled and confirmed ${report.filled.length} field${report.filled.length === 1 ? '' : 's'}.`, ...report.failed.map((f) => f.error), ...report.refused.map((r) => r.reason)].filter(Boolean);
      report.narration = parts.join(' ') || 'Nothing was filled.';
      return report;
    },
    async undoFill({ sessionId, fillId: id }) {
      const rec = fills.get(sessionId)?.find((f) => f.id === id);
      if (!rec || rec.status === 'undone') return { restored: false, error: 'Already undone.' };
      rec.status = 'undone'; log('undo', `Undid ${rec.label.toLowerCase()}.`, 'key', sessionId, rec.fieldKey);
      return { restored: true };
    },
    async stop() { log('stop', 'Stopped.', 'key'); },
    async rescan() { await wait(200); emitForm(); },
    async endSession() { demoSessionId = null; },
  };

  const emitForm = () => {
    if (!profiles.length) return;
    const pid = profiles[0].id;
    const site = checkSiteImpl(pid, DEMO_URL);
    const blocked = site.status !== 'approved';
    demoSessionId = blocked ? null : uuid();
    const payload: FormDetectedPayload = {
      sessionId: demoSessionId, profileId: pid, url: DEMO_URL, pageTitle: 'SkyWay: Passenger details',
      status: blocked ? 'blocked' : 'active', site,
      fields: demoFields.map((f) => {
        const e = entry(f.fieldKey);
        const has = values.get(pid)?.has(f.fieldKey) ?? false;
        return {
          ...f, sensitivity: e.neverStore ? 'blocked' : e.sensitivity, hasValue: has, required: f.pageLabel.endsWith('*'),
          explanation: e.neverStore ? `This asks for your ${e.label.toLowerCase()}. You'll enter this one yourself.` : `This asks for your ${e.label.toLowerCase()}.`,
        };
      }),
      narration: blocked ? site.explanation : `This page is asking for passenger details. It has ${demoFields.length} fields.`,
    };
    log('detect', payload.narration, 'key', demoSessionId);
    formListeners.forEach((cb) => cb(payload));
  };

  let ready: Promise<void> = Promise.resolve();
  if (opts.seed) {
    ready = (async () => {
      const { profileId } = await vault.setup({ pin: '246810', profileName: 'Priya' });
      const set = (key: string, value: string) => vault.setField({ profileId, key, value, source: 'setup' });
      await set('identity.given_name', 'Priya'); await set('identity.family_name', 'Sharma');
      await set('identity.date_of_birth', '1994-03-14'); await set('contact.phone', '+919876543210');
      await set('contact.email', 'priya.sharma@example.com'); await set('travel.seat_preference', 'Aisle');
      await set('documents.passport_number', 'Z1234573');
      await vault.approveSite({ profileId, url: 'https://www.skyway-demo.example', displayName: 'SkyWay (demo)' });
      lock();
    })();
  }

  return { vault, session, __emitForm: emitForm, ready };
}
