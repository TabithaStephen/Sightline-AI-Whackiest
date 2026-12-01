import type { FormField } from '../schemas/field.js';
import type {
  Approval,
  FillPreviewItem,
  FillRecord,
  MainVaultApi,
  SiteCheck,
  StartSessionResult,
} from './contracts-mirror.js';
import { matchNarration, matchPageFieldsToVault, type KeyMatch, type MatchResult } from './matching.js';

/**
 * The main-process fill orchestrator.
 *
 * Implements the secure flow from database/INTEGRATION.md:
 *
 *   startSession → describeProfileForAI → (deterministic match, LLM for the rest)
 *     → previewFill → renderer approvals → revealForFill → fill → markFillResult
 *
 * Boundaries this class exists to enforce:
 *
 *  - It runs in the ELECTRON MAIN PROCESS only. startSession, revealForFill,
 *    markFillResult, undoFill and log are main-process-only per the contract,
 *    so none of them is reachable over HTTP or IPC from the renderer.
 *  - Approvals come FROM the renderer as approval ids. This class never creates
 *    an approval on the user's behalf for a fill it is about to perform.
 *  - It never submits, pays or confirms. It writes field values and stops.
 *  - Values travel only from revealForFill to the browser bridge. They are not
 *    returned to callers, not logged, and never sent to an AI provider.
 */

/** How the browser bridge (extension / content script) is driven. */
export interface BrowserBridge {
  /**
   * Writes one value into one field using native input events, then reads it
   * back. Resolves with whether the page accepted the value.
   */
  fill(input: {
    pageFieldRef: string;
    value: string;
  }): Promise<{ accepted: boolean; error?: string; previousValue?: string }>;
}

export interface SessionStartOutcome {
  status: 'active' | 'blocked';
  sessionId: string | null;
  site: SiteCheck;
  /** Spoken explanation when the site is blocked. */
  narration: string;
}

export interface PlanOutcome {
  sessionId: string;
  /** Vault-rendered preview rows: standard values shown, sensitive masked. */
  preview: FillPreviewItem[];
  /** The backend's per-page-field view, including fields with no key. */
  matches: KeyMatch[];
  /** Keys eligible for one fill_batch approval (standard only). */
  standardKeys: string[];
  /** Keys each needing their own single-use sensitive_field approval. */
  sensitiveKeys: string[];
  needsUserInput: KeyMatch[];
  blocked: KeyMatch[];
  unresolvedForAi: MatchResult['unresolvedForAi'];
  narration: string;
}

/** One approval the renderer obtained, passed back to main for execution. */
export interface ApprovedFillInstruction {
  approvalId: string;
  fieldKey: string;
  pageFieldRef: string;
  pageLabel?: string;
}

export interface ExecutionReport {
  filled: Array<{ fieldKey: string; pageFieldRef: string; fillId: number }>;
  failed: Array<{ fieldKey: string; pageFieldRef: string; error: string }>;
  refused: Array<{ fieldKey: string; pageFieldRef: string; reason: string }>;
  narration: string;
}

export class FillOrchestrator {
  constructor(
    private readonly vault: MainVaultApi,
    private readonly bridge: BrowserBridge,
  ) {}

  /** Step 1. Opens a session, honouring the vault's site verdict. */
  startSession(input: { profileId: string; url: string; pageTitle?: string }): SessionStartOutcome {
    const result: StartSessionResult = this.vault.startSession(input);

    if (result.session.status === 'blocked') {
      this.safeLog({
        sessionId: result.session.id,
        stage: 'blocked',
        importance: 'key',
        message: result.site.explanation,
      });
      return {
        status: 'blocked',
        sessionId: null,
        site: result.site,
        narration: result.site.explanation,
      };
    }

    return {
      status: 'active',
      sessionId: result.session.id,
      site: result.site,
      narration: result.site.explanation,
    };
  }

  /**
   * Step 2–5. Describes the profile for the AI layer (keys only), matches the
   * page deterministically, and asks the vault to render the preview.
   *
   * Produces no approval and fills nothing.
   */
  planFill(input: { sessionId: string; profileId: string; fields: FormField[] }): PlanOutcome {
    // Keys, labels and hasValue only. No values cross this line.
    const descriptors = this.vault.describeProfileForAI(input.profileId);

    this.safeLog({
      sessionId: input.sessionId,
      stage: 'detect',
      importance: 'key',
      message: `This page has ${input.fields.length} field${input.fields.length === 1 ? '' : 's'}.`,
    });

    const result = matchPageFieldsToVault(input.fields, descriptors);
    const narration = matchNarration(result);

    this.safeLog({
      sessionId: input.sessionId,
      stage: 'match',
      importance: 'key',
      message: narration,
    });

    for (const m of result.needsUserInput) {
      this.safeLog({
        sessionId: input.sessionId,
        stage: 'missing',
        importance: 'detail',
        ...(m.fieldKey ? { fieldKey: m.fieldKey } : {}),
        message: `I could not fill ${m.pageLabel ?? m.category.replace(/_/g, ' ')}. ${m.explanation}`,
      });
    }

    // The vault renders the preview: standard values shown, sensitive masked.
    const keysToPreview = [...result.standardKeysWithValues, ...result.sensitiveKeysWithValues];
    const preview =
      keysToPreview.length > 0
        ? this.vault.previewFill({ sessionId: input.sessionId, fieldKeys: keysToPreview })
        : [];

    return {
      sessionId: input.sessionId,
      preview,
      matches: result.matches,
      standardKeys: result.standardKeysWithValues,
      sensitiveKeys: result.sensitiveKeysWithValues,
      needsUserInput: result.needsUserInput,
      blocked: result.blocked,
      unresolvedForAi: result.unresolvedForAi,
      narration,
    };
  }

  /**
   * Steps 6–11. Executes fills the user has already approved in the renderer.
   *
   * Each instruction must carry an approvalId the renderer obtained from
   * vault.recordApproval. This method does not create approvals; if the vault
   * rejects one (expired, used, denied, wrong kind, blocked key) the fill is
   * refused and reported, not retried.
   */
  async executeApprovedFills(input: {
    sessionId: string;
    instructions: ApprovedFillInstruction[];
  }): Promise<ExecutionReport> {
    const filled: ExecutionReport['filled'] = [];
    const failed: ExecutionReport['failed'] = [];
    const refused: ExecutionReport['refused'] = [];

    for (const instruction of input.instructions) {
      // The vault is the authority. A blocked key throws NEVER_STORE here.
      let revealed: { fillId: number; value: string };
      try {
        revealed = this.vault.revealForFill({
          sessionId: input.sessionId,
          approvalId: instruction.approvalId,
          fieldKey: instruction.fieldKey,
          pageFieldRef: instruction.pageFieldRef,
          ...(instruction.pageLabel ? { pageLabel: instruction.pageLabel } : {}),
        });
      } catch (error) {
        const reason = describeVaultError(error);
        refused.push({
          fieldKey: instruction.fieldKey,
          pageFieldRef: instruction.pageFieldRef,
          reason,
        });
        this.safeLog({
          sessionId: input.sessionId,
          stage: 'error',
          importance: 'key',
          fieldKey: instruction.fieldKey,
          message: `I did not fill ${instruction.pageLabel ?? instruction.fieldKey}. ${reason}`,
        });
        continue;
      }

      // The value exists only in this scope and in the bridge call. Never logged.
      try {
        const outcome = await this.bridge.fill({
          pageFieldRef: instruction.pageFieldRef,
          value: revealed.value,
        });

        this.vault.markFillResult({
          fillId: revealed.fillId,
          accepted: outcome.accepted,
          ...(outcome.error ? { error: outcome.error } : {}),
        });

        if (outcome.accepted) {
          filled.push({
            fieldKey: instruction.fieldKey,
            pageFieldRef: instruction.pageFieldRef,
            fillId: revealed.fillId,
          });
        } else {
          failed.push({
            fieldKey: instruction.fieldKey,
            pageFieldRef: instruction.pageFieldRef,
            error: outcome.error ?? 'The website did not accept this value.',
          });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'The fill could not be completed.';
        this.vault.markFillResult({ fillId: revealed.fillId, accepted: false, error: message });
        failed.push({
          fieldKey: instruction.fieldKey,
          pageFieldRef: instruction.pageFieldRef,
          error: message,
        });
      }
    }

    const narration = executionNarration(filled.length, failed.length, refused.length);
    this.safeLog({
      sessionId: input.sessionId,
      stage: 'verify',
      importance: 'key',
      message: narration,
    });

    return { filled, failed, refused, narration };
  }

  /** Undo one fill, restoring whatever the page held before. */
  async undo(fillId: number): Promise<{ restored: boolean; error?: string }> {
    try {
      const { pageFieldRef, previousValue } = this.vault.undoFill(fillId);
      const outcome = await this.bridge.fill({ pageFieldRef, value: previousValue });
      return outcome.accepted
        ? { restored: true }
        : { restored: false, ...(outcome.error ? { error: outcome.error } : {}) };
    } catch (error) {
      return { restored: false, error: describeVaultError(error) };
    }
  }

  summary(sessionId: string): FillRecord[] {
    return this.vault.sessionSummary(sessionId);
  }

  /**
   * Ends the session. Sightline never submits or pays: the final action is
   * recorded only to log that the USER performed it themselves.
   */
  endSession(input: { sessionId: string; completed: boolean }): void {
    this.vault.endSession({
      sessionId: input.sessionId,
      status: input.completed ? 'completed' : 'abandoned',
    });
  }

  /** Logging must never break a fill, so failures here are swallowed. */
  private safeLog(entry: Parameters<MainVaultApi['log']>[0]): void {
    try {
      this.vault.log(entry);
    } catch {
      /* activity logging is best-effort */
    }
  }
}

function describeVaultError(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = String((error as { code: unknown }).code);
    const message =
      'message' in error ? String((error as { message: unknown }).message) : '';
    switch (code) {
      case 'NEVER_STORE':
        return 'Sightline never fills passwords, one-time codes or card details. Please enter this one yourself.';
      case 'APPROVAL_EXPIRED':
        return 'That approval has expired. Please approve it again.';
      case 'APPROVAL_USED':
        return 'That approval has already been used. Please approve it again.';
      case 'APPROVAL_DENIED':
      case 'APPROVAL_REQUIRED':
        return 'I do not have your approval for this field, so I left it alone.';
      case 'SITE_NOT_APPROVED':
        return 'This website is not on your approved list, so I stopped.';
      case 'SESSION_CLOSED':
        return 'The page changed, so I need to start again.';
      case 'LOCKED':
        return 'Your profile is locked. Please unlock it and try again.';
      default:
        return message || 'Something went wrong, so I did not fill this field.';
    }
  }
  return error instanceof Error ? error.message : 'Something went wrong.';
}

function executionNarration(filled: number, failed: number, refused: number): string {
  const parts: string[] = [];
  parts.push(
    filled === 0
      ? 'I did not fill anything.'
      : `Filled and confirmed ${filled} field${filled === 1 ? '' : 's'}.`,
  );
  if (failed > 0) {
    parts.push(
      `The website did not accept ${failed} field${failed === 1 ? '' : 's'}, so please check ${failed === 1 ? 'it' : 'them'}.`,
    );
  }
  if (refused > 0) {
    parts.push(`I left ${refused} field${refused === 1 ? '' : 's'} alone.`);
  }
  parts.push('I have not submitted anything — that is still up to you.');
  return parts.join(' ');
}
