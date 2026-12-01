/**
 * Renderer-side view of what the Electron preload exposes on `window.sightline`.
 *
 * `vault` is the agreed contract from database/src/contracts.ts (+ onLocked from
 * database/src/ipc/preload.ts). We restate the onLocked addition here instead of
 * importing the preload module, so the renderer depends on contracts only.
 *
 * `session` is a PROPOSAL for the backend team. See frontend/INTEGRATION-NOTES.md.
 */
import type { RendererVaultApi, SiteCheck } from '@sightline/vault/contracts';

export interface VaultBridge extends RendererVaultApi {
  /** Fires when the vault locks (auto-lock or manual). Returns an unsubscribe fn. */
  onLocked(cb: () => void): () => void;
}

// ── PROPOSED: form-session bridge (main ⇄ renderer). Not agreed yet. ─────────

/** One field on the page, as matched by the backend orchestrator (KeyMatch, trimmed). */
export interface PageFieldMatch {
  pageFieldRef: string;
  pageLabel: string | null;
  /** Catalog key, or null when the page asks for something the catalog has no key for. */
  fieldKey: string | null;
  sensitivity: 'standard' | 'sensitive' | 'blocked';
  hasValue: boolean;
  required: boolean;
  /** Plain-language sentence, e.g. "This asks for your date of birth." */
  explanation: string;
}

/**
 * Payload of the "form detected" event. Mirrors the backend's
 * SessionStartOutcome + PlanOutcome so main can send both in one message.
 */
export interface FormDetectedPayload {
  sessionId: string | null; // null when status is 'blocked'
  profileId: string;
  url: string;
  pageTitle: string | null;
  status: 'active' | 'blocked';
  site: SiteCheck;
  fields: PageFieldMatch[];
  /** Spoken opener from the backend, e.g. "This page has eight fields." */
  narration: string;
}

/** Mirrors the backend orchestrator's ApprovedFillInstruction. */
export interface ApprovedFillInstruction {
  approvalId: string;
  fieldKey: string;
  pageFieldRef: string;
  pageLabel?: string;
}

/** Mirrors the backend orchestrator's ExecutionReport. */
export interface ExecutionReport {
  filled: Array<{ fieldKey: string; pageFieldRef: string; fillId: number }>;
  failed: Array<{ fieldKey: string; pageFieldRef: string; error: string }>;
  refused: Array<{ fieldKey: string; pageFieldRef: string; reason: string }>;
  narration: string;
}

export interface SessionBridge {
  /** Main → renderer. Returns an unsubscribe fn. */
  onFormDetected(cb: (payload: FormDetectedPayload) => void): () => void;
  /** Main → renderer: the page navigated away or the session closed. */
  onSessionEnded?(cb: (info: { sessionId: string; reason: string }) => void): () => void;
  /** Renderer → main: run fills for approvals the user just gave. */
  executeApprovedFills(input: { sessionId: string; instructions: ApprovedFillInstruction[] }): Promise<ExecutionReport>;
  /** Renderer → main: undo one fill (vault.undoFill is main-only). */
  undoFill(input: { sessionId: string; fillId: number }): Promise<{ restored: boolean; error?: string }>;
  /** Renderer → main: the user pressed Stop. Halt any fill in progress. */
  stop(): Promise<void>;
  /** Renderer → main: look at the current page again (e.g. right after the user approves the site). */
  rescan(): Promise<void>;
  /** Renderer → main: user finished or abandoned this page. */
  endSession(input: { sessionId: string; completed: boolean }): Promise<void>;
}

export interface SightlineWindowApi {
  vault: VaultBridge;
  session?: SessionBridge;
}

declare global {
  interface Window {
    sightline?: SightlineWindowApi;
  }
}
