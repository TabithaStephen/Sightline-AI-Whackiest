/**
 * MIRROR of database/src/contracts.ts (branch: database-work, package @sightline/vault).
 *
 * The vault package is not installed on backend-work, so the types the backend
 * needs are mirrored here to keep this branch compiling and testable on its own.
 *
 * ON MERGE, DELETE THIS FILE and replace every import of it with:
 *
 *     import type { ... } from '@sightline/vault/contracts';
 *
 * Nothing here is re-declared beyond what the backend actually uses, and no
 * shape is altered. If a shape below disagrees with database/src/contracts.ts,
 * contracts.ts wins.
 */

export type VaultFieldCategory =
  | 'identity'
  | 'contact'
  | 'address'
  | 'travel'
  | 'emergency'
  | 'documents'
  | 'custom'
  | 'blocked';

/** Note: the vault has TWO levels. "never fill" is category 'blocked' + neverStore. */
export type VaultSensitivity = 'standard' | 'sensitive';

export type ValueFormat = 'text' | 'date' | 'email' | 'tel' | 'enum' | 'country' | 'airport';
export type ApprovalKind = 'fill_batch' | 'sensitive_field' | 'final_action' | 'save_detail';
export type ApprovalMethod = 'voice' | 'keyboard' | 'tap';
export type SessionStatus = 'active' | 'completed' | 'abandoned' | 'blocked';
export type VaultFillStatus = 'revealed' | 'verified' | 'rejected' | 'undone';
export type SiteCheckStatus =
  | 'approved'
  | 'unknown'
  | 'revoked'
  | 'lookalike'
  | 'insecure'
  | 'invalid';
export type ActivityStage =
  | 'detect' | 'read' | 'match' | 'missing' | 'approval' | 'fill' | 'verify' | 'undo'
  | 'error' | 'blocked' | 'explain' | 'compare' | 'vault' | 'stop' | 'final_action';
export type Importance = 'key' | 'detail';
export type FieldSource = 'setup' | 'voice' | 'typed' | 'form_prompt' | 'import';

export type VaultErrorCode =
  | 'NOT_INITIALIZED' | 'ALREADY_INITIALIZED' | 'LOCKED' | 'BAD_CREDENTIALS' | 'RATE_LIMITED'
  | 'DEVICE_UNLOCK_UNAVAILABLE' | 'NEVER_STORE' | 'SENSITIVITY_FLOOR' | 'NOT_FOUND'
  | 'INVALID_INPUT' | 'SITE_NOT_APPROVED' | 'SESSION_CLOSED' | 'APPROVAL_REQUIRED'
  | 'APPROVAL_DENIED' | 'APPROVAL_EXPIRED' | 'APPROVAL_USED' | 'BACKUP_INVALID' | 'INTERNAL';

export interface VaultErrorShape {
  code: VaultErrorCode;
  message: string;
  retryAt?: string;
}

export interface CatalogEntry {
  key: string;
  category: VaultFieldCategory;
  label: string;
  sensitivity: VaultSensitivity;
  neverStore: boolean;
  format: ValueFormat;
  enumValues: string[];
  autocomplete: string[];
  synonyms: string[];
  builtin: boolean;
}

/** Safe for the AI service: keys and labels only, NEVER values. */
export interface AiFieldDescriptor {
  key: string;
  label: string;
  category: VaultFieldCategory;
  sensitivity: VaultSensitivity;
  format: ValueFormat;
  enumValues: string[];
  autocomplete: string[];
  synonyms: string[];
  hasValue: boolean;
}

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

export interface SiteCheck {
  status: SiteCheckStatus;
  host: string;
  origin: string;
  resembles?: string;
  explanation: string;
}

export interface StartSessionResult {
  session: FillSession;
  site: SiteCheck;
}

export interface FillPreviewItem {
  key: string;
  label: string;
  sensitivity: VaultSensitivity;
  hasValue: boolean;
  /** Standard: the value. Sensitive: masked. */
  display: string | null;
  requiresSeparateApproval: boolean;
}

export interface RecordApprovalInput {
  sessionId: string;
  kind: ApprovalKind;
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
  pageFieldRef: string;
  pageLabel?: string;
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
  sensitivity: VaultSensitivity;
  display: string | null;
  status: VaultFillStatus;
  error: string | null;
  revealedAt: string;
  completedAt: string | null;
}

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

/**
 * The subset of the Vault class the backend's main-process orchestrator uses.
 *
 * Deliberately NOT a full mirror of RendererVaultApi: these are main-process
 * only methods and must never be reachable from the renderer.
 */
export interface MainVaultApi {
  getCatalog(): CatalogEntry[];
  findByAutocomplete(token: string): CatalogEntry | undefined;
  describeProfileForAI(profileId: string): AiFieldDescriptor[];
  startSession(input: { profileId: string; url: string; pageTitle?: string }): StartSessionResult;
  endSession(input: {
    sessionId: string;
    status: Extract<SessionStatus, 'completed' | 'abandoned'>;
  }): FillSession;
  previewFill(input: { sessionId: string; fieldKeys: string[] }): FillPreviewItem[];
  recordApproval(input: RecordApprovalInput): Approval;
  revealForFill(input: RevealForFillInput): RevealForFillResult;
  markFillResult(input: { fillId: number; accepted: boolean; error?: string }): void;
  undoFill(fillId: number): { pageFieldRef: string; previousValue: string };
  sessionSummary(sessionId: string): FillRecord[];
  log(input: LogInput): ActivityEntry;
}
