/**
 * Shared contract between the database layer, the backend (Electron main
 * process / AI layer) and the frontend (React renderer).
 *
 * This file has NO runtime dependencies on Node or Electron, so the frontend
 * can import it directly for types:  import type { ... } from '@sightline/vault/contracts'
 */

// ── Enums ──────────────────────────────────────────────────────────────────
export type FieldCategory = 'identity' | 'contact' | 'address' | 'travel' | 'emergency' | 'documents' | 'custom' | 'blocked';
export type Sensitivity = 'standard' | 'sensitive';
export type ValueFormat = 'text' | 'date' | 'email' | 'tel' | 'enum' | 'country' | 'airport';
export type FieldSource = 'setup' | 'voice' | 'typed' | 'form_prompt' | 'import';
export type ApprovalKind = 'fill_batch' | 'sensitive_field' | 'final_action' | 'save_detail';
export type ApprovalMethod = 'voice' | 'keyboard' | 'tap';
export type SessionStatus = 'active' | 'completed' | 'abandoned' | 'blocked';
export type FillStatus = 'revealed' | 'verified' | 'rejected' | 'undone';
export type ActivityStage =
  | 'detect' | 'read' | 'match' | 'missing' | 'approval' | 'fill' | 'verify' | 'undo'
  | 'error' | 'blocked' | 'explain' | 'compare' | 'vault' | 'stop' | 'final_action';
export type Importance = 'key' | 'detail';
export type NarrationLevel = 'full' | 'key' | 'on_request';
export type SiteCheckStatus = 'approved' | 'unknown' | 'revoked' | 'lookalike' | 'insecure' | 'invalid';

// ── Errors (serialisable across IPC) ─────────────────────────────────────────
export type VaultErrorCode =
  | 'NOT_INITIALIZED' | 'ALREADY_INITIALIZED' | 'LOCKED' | 'BAD_CREDENTIALS' | 'RATE_LIMITED'
  | 'DEVICE_UNLOCK_UNAVAILABLE' | 'NEVER_STORE' | 'SENSITIVITY_FLOOR' | 'NOT_FOUND' | 'INVALID_INPUT'
  | 'SITE_NOT_APPROVED' | 'SESSION_CLOSED' | 'APPROVAL_REQUIRED' | 'APPROVAL_DENIED'
  | 'APPROVAL_EXPIRED' | 'APPROVAL_USED' | 'BACKUP_INVALID' | 'REAUTH_REQUIRED' | 'INTERNAL';

export interface VaultErrorShape {
  code: VaultErrorCode;
  message: string;
  /** Present for RATE_LIMITED. ISO timestamp. */
  retryAt?: string;
}

// ── Vault lifecycle ─────────────────────────────────────────────────────────
export interface VaultStatus {
  initialized: boolean;
  unlocked: boolean;
  deviceUnlockAvailable: boolean;  // OS keychain protector configured
  deviceUnlockEnabled: boolean;    // user turned on biometric/device unlock
  lockedUntil: string | null;      // brute-force back-off
  autoLockMinutes: number;
  /** True for ~60 s after the PIN (or biometrics) was entered. Needed to reveal sensitive data. */
  recentlyVerified: boolean;
  /** Plain-language security warnings to show and speak, e.g. no OS keychain on this device. */
  warnings: string[];
}

export interface SetupResult {
  profileId: string;
  /** Show ONCE, read aloud with spelled-out groups, never store. */
  recoveryCode: string;
}

// ── Catalog & profile ────────────────────────────────────────────────────────
export interface CatalogEntry {
  key: string;
  category: FieldCategory;
  label: string;
  sensitivity: Sensitivity;
  neverStore: boolean;
  format: ValueFormat;
  enumValues: string[];
  autocomplete: string[];
  synonyms: string[];
  builtin: boolean;
}

export interface Profile {
  id: string;
  displayName: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Safe for the AI service: keys and labels only, never values. */
export interface AiFieldDescriptor {
  key: string;
  label: string;
  category: FieldCategory;
  sensitivity: Sensitivity;
  format: ValueFormat;
  enumValues: string[];
  autocomplete: string[];
  synonyms: string[];
  hasValue: boolean;
}

/** For the Profile screen. Sensitive values are masked unless revealField() is called. */
export interface DisplayField {
  key: string;
  label: string;
  category: FieldCategory;
  sensitivity: Sensitivity;
  format: ValueFormat;
  display: string;
  masked: boolean;
  source: FieldSource;
  updatedAt: string;
}

export interface SetFieldInput {
  profileId: string;
  key: string;
  value: string;
  source: FieldSource;
  /** Can only raise sensitivity, never lower it below the catalog default. */
  sensitivity?: Sensitivity;
}

export interface CustomFieldInput {
  label: string;
  category?: Exclude<FieldCategory, 'blocked' | 'documents'>;
  sensitivity?: Sensitivity;
  synonyms?: string[];
}

// ── Sites ───────────────────────────────────────────────────────────────────
export interface ApprovedSite {
  id: number;
  profileId: string;
  origin: string;               // e.g. 'https://www.example.com'
  host: string;
  includeSubdomains: boolean;
  displayName: string | null;
  approvedAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface SiteCheck {
  status: SiteCheckStatus;
  host: string;
  origin: string;
  site?: ApprovedSite;
  /** For 'lookalike': the approved host this one imitates. Speak it! */
  resembles?: string;
  /** Plain-language sentence for narration. */
  explanation: string;
}

// ── Fill pipeline ───────────────────────────────────────────────────────────
export interface FillSession {
  id: string;
  profileId: string;
  origin: string;
  host: string;
  status: SessionStatus;
  blockReason: string | null;
  startedAt: string;
  endedAt: string | null;
}

export interface StartSessionResult {
  session: FillSession;
  site: SiteCheck;
}

export interface FillPreviewItem {
  key: string;
  label: string;
  sensitivity: Sensitivity;
  hasValue: boolean;
  /** Standard: the value (e.g. "Priya"). Sensitive: masked (e.g. "•••••21"). */
  display: string | null;
  requiresSeparateApproval: boolean;
}

export interface RecordApprovalInput {
  sessionId: string;
  kind: ApprovalKind;
  /** fill_batch: standard keys only. sensitive_field: exactly one sensitive key. */
  fieldKeys?: string[];
  decision: 'approved' | 'denied';
  method: ApprovalMethod;
}

export interface Approval {
  id: string;
  sessionId: string;
  kind: ApprovalKind;
  fieldKeys: string[];
  decision: 'approved' | 'denied';
  method: ApprovalMethod;
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
}

export interface RevealForFillInput {
  sessionId: string;
  approvalId: string;
  fieldKey: string;
  /** Stable reference from the browser bridge (selector / element id). */
  pageFieldRef: string;
  pageLabel?: string;
  /** Page value before filling, kept encrypted so the fill can be undone. */
  previousValue?: string;
}

export interface RevealForFillResult {
  fillId: number;
  value: string;
}

export interface FillRecord {
  id: number;
  fieldKey: string;
  label: string;
  pageFieldRef: string;
  pageLabel: string | null;
  sensitivity: Sensitivity;
  display: string | null;  // masked for sensitive
  status: FillStatus;
  error: string | null;
  revealedAt: string;
  completedAt: string | null;
}

// ── Activity / narration log ────────────────────────────────────────────────
export interface LogInput {
  profileId?: string;
  sessionId?: string;
  stage: ActivityStage;
  importance?: Importance;
  fieldKey?: string;
  message: string;
}

export interface ActivityEntry {
  id: number;
  ts: string;
  stage: ActivityStage;
  importance: Importance;
  sessionId: string | null;
  fieldKey: string | null;
  message: string;
}

export interface ActivityQuery {
  profileId?: string;
  sessionId?: string;
  importance?: Importance;
  limit?: number;
  before?: string;
}

// ── Settings ────────────────────────────────────────────────────────────────
export interface AccessibilitySettings {
  fontScale: number;
  contrast: 'standard' | 'high-dark' | 'high-light';
  voiceRate: number;
  voiceName: string | null;
  narrationLevel: NarrationLevel;
  responseLength: 'short' | 'medium' | 'detailed';
  language: string;
}

// ── IPC surface ─────────────────────────────────────────────────────────────

/**
 * Methods the renderer (frontend) may call through `window.sightline.vault`.
 * All return Promises over IPC.
 *
 * Deliberately NOT exposed to the renderer (main-process only):
 *   startSession, endSession, revealForFill, markFillResult, undoFill, log.
 * Those carry plaintext values to the browser bridge and must stay in main.
 */
export interface RendererVaultApi {
  status(): Promise<VaultStatus>;
  setup(input: { pin: string; profileName: string }): Promise<SetupResult>;
  unlockWithPin(pin: string): Promise<VaultStatus>;
  unlockWithDevice(): Promise<VaultStatus>;
  recoverWithCode(input: { recoveryCode: string; newPin: string }): Promise<VaultStatus>;
  changePin(input: { oldPin: string; newPin: string }): Promise<void>;
  /** Re-enter the PIN before revealField (sensitive), exportBackup or turning on device unlock. */
  reauthenticate(pin: string): Promise<VaultStatus>;
  /** Same, using biometrics (only when the app provides a biometric prompt). */
  reauthenticateWithDevice(): Promise<VaultStatus>;
  setDeviceUnlock(enabled: boolean): Promise<VaultStatus>;
  setAutoLockMinutes(minutes: number): Promise<VaultStatus>;
  lock(): Promise<VaultStatus>;

  listProfiles(): Promise<Profile[]>;
  getDefaultProfileId(): Promise<string>;
  createProfile(displayName: string): Promise<Profile>;
  renameProfile(input: { profileId: string; displayName: string }): Promise<Profile>;
  deleteProfile(profileId: string): Promise<void>;

  getCatalog(): Promise<CatalogEntry[]>;
  addCustomField(input: CustomFieldInput): Promise<CatalogEntry>;
  listFields(profileId: string): Promise<DisplayField[]>;
  /** Sensitive details need reauthenticate() within the last ~60 s, else REAUTH_REQUIRED. */
  revealField(input: { profileId: string; key: string }): Promise<string>;
  setField(input: SetFieldInput): Promise<DisplayField>;
  deleteField(input: { profileId: string; key: string }): Promise<void>;

  listSites(profileId: string): Promise<ApprovedSite[]>;
  approveSite(input: { profileId: string; url: string; includeSubdomains?: boolean; displayName?: string }): Promise<ApprovedSite>;
  revokeSite(siteId: number): Promise<void>;
  checkSite(input: { profileId: string; url: string }): Promise<SiteCheck>;

  previewFill(input: { sessionId: string; fieldKeys: string[] }): Promise<FillPreviewItem[]>;
  recordApproval(input: RecordApprovalInput): Promise<Approval>;
  sessionSummary(sessionId: string): Promise<FillRecord[]>;

  listActivity(query: ActivityQuery): Promise<ActivityEntry[]>;
  clearActivity(input: { profileId: string }): Promise<void>;

  getSettings(profileId: string): Promise<AccessibilitySettings>;
  updateSettings(input: { profileId: string; patch: Partial<AccessibilitySettings> }): Promise<AccessibilitySettings>;

  /** Needs reauthenticate() within the last ~60 s. */
  exportBackup(passphrase: string): Promise<string>;
  importBackup(input: { backup: string; passphrase: string }): Promise<void>;
  wipe(input: { confirm: 'DELETE EVERYTHING' }): Promise<void>;
}

export const RENDERER_METHODS = [
  'status', 'setup', 'unlockWithPin', 'unlockWithDevice', 'recoverWithCode', 'changePin',
  'reauthenticate', 'reauthenticateWithDevice',
  'setDeviceUnlock', 'setAutoLockMinutes', 'lock',
  'listProfiles', 'getDefaultProfileId', 'createProfile', 'renameProfile', 'deleteProfile',
  'getCatalog', 'addCustomField', 'listFields', 'revealField', 'setField', 'deleteField',
  'listSites', 'approveSite', 'revokeSite', 'checkSite',
  'previewFill', 'recordApproval', 'sessionSummary',
  'listActivity', 'clearActivity',
  'getSettings', 'updateSettings',
  'exportBackup', 'importBackup', 'wipe',
] as const satisfies readonly (keyof RendererVaultApi)[];

export type RendererMethod = (typeof RENDERER_METHODS)[number];

/** IPC channel for a method, e.g. 'sightline:vault:setField'. */
export const vaultChannel = (method: RendererMethod): string => `sightline:vault:${method}`;
/** Main -> renderer push event when the vault auto-locks. */
export const VAULT_LOCKED_EVENT = 'sightline:vault:locked';

/** Envelope every IPC call resolves to (errors are not thrown across IPC). */
export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: VaultErrorShape };
