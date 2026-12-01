import type { FieldAnalysis } from '../schemas/field.js';
import type { ProfileMatch } from './matcher.js';
import { explanationForCategory } from './explain.js';

/**
 * Missing-information detection.
 *
 * Tells the user exactly what Sightline cannot answer for them, so they are
 * never left guessing why a field stayed empty.
 */

export interface MissingDetail {
  fieldId: string;
  label: string | null;
  category: string;
  required: boolean;
  /** What the user should do about it, in plain language. */
  prompt: string;
  reason:
    | 'not_in_profile'
    | 'journey_specific'
    | 'ambiguous_match'
    | 'needs_explicit_approval'
    | 'never_fillable'
    | 'unrecognised_field';
}

export interface MissingReport {
  /** Everything the user needs to supply or confirm, in one list. */
  missing: MissingDetail[];
  /** Fields whose meaning could not be decided between two categories. */
  ambiguous: MissingDetail[];
  /** Sensitive fields that need explicit approval each time they are used. */
  needsExplicitApproval: MissingDetail[];
  /** Credential-class fields Sightline will never fill. */
  neverFillable: MissingDetail[];
  /** Required fields that cannot be filled — the ones that actually block the user. */
  blockingRequired: MissingDetail[];
  narration: string;
}

function detail(
  analysis: FieldAnalysis,
  reason: MissingDetail['reason'],
  prompt: string,
): MissingDetail {
  return {
    fieldId: analysis.fieldId,
    label: analysis.label,
    category: analysis.category,
    required: analysis.required,
    prompt,
    reason,
  };
}

export function detectMissing(
  analyses: FieldAnalysis[],
  matches: ProfileMatch[],
): MissingReport {
  const byId = new Map(matches.map((m) => [m.fieldId, m]));

  const missing: MissingDetail[] = [];
  const ambiguous: MissingDetail[] = [];
  const needsExplicitApproval: MissingDetail[] = [];
  const neverFillable: MissingDetail[] = [];

  for (const a of analyses) {
    const match = byId.get(a.fieldId);

    if (a.sensitivity === 'never_fill') {
      neverFillable.push(
        detail(
          a,
          'never_fillable',
          `${explanationForCategory(a.category)} Please enter this one yourself.`,
        ),
      );
      continue;
    }

    if (a.ambiguous) {
      ambiguous.push(
        detail(
          a,
          'ambiguous_match',
          `I am not certain whether this field wants your ${a.category.replace(/_/g, ' ')} or your ${(a.alternateCategories[0] ?? 'something else').replace(/_/g, ' ')}. Could you confirm?`,
        ),
      );
    }

    if (a.category === 'unknown') {
      missing.push(
        detail(
          a,
          'unrecognised_field',
          `I could not work out what this field is asking for. ${a.explanation}`,
        ),
      );
      continue;
    }

    if (a.sensitivity === 'sensitive' && match?.value) {
      needsExplicitApproval.push(
        detail(
          a,
          'needs_explicit_approval',
          `This field asks for your ${a.category.replace(/_/g, ' ')}, which is sensitive. I will ask for your approval before entering it.`,
        ),
      );
      continue;
    }

    if (!match?.value) {
      const reason =
        match?.unavailableReason === 'journey_specific' ? 'journey_specific' : 'not_in_profile';
      const prompt =
        reason === 'journey_specific'
          ? `${explanationForCategory(a.category)} This is about this particular trip, so I need you to tell me.`
          : `${explanationForCategory(a.category)} This is not in your profile yet. Would you like to tell me now, and should I save it for next time?`;
      missing.push(detail(a, reason, prompt));
    }
  }

  const blockingRequired = [...missing, ...neverFillable].filter((d) => d.required);

  return {
    missing,
    ambiguous,
    needsExplicitApproval,
    neverFillable,
    blockingRequired,
    narration: narrate(missing, ambiguous, needsExplicitApproval, neverFillable),
  };
}

function narrate(
  missing: MissingDetail[],
  ambiguous: MissingDetail[],
  sensitive: MissingDetail[],
  never: MissingDetail[],
): string {
  if (
    missing.length === 0 &&
    ambiguous.length === 0 &&
    sensitive.length === 0 &&
    never.length === 0
  ) {
    return 'I have everything I need for this form.';
  }
  const parts: string[] = [];
  if (missing.length > 0) {
    const names = missing
      .slice(0, 3)
      .map((m) => m.label ?? m.category.replace(/_/g, ' '))
      .join(', ');
    parts.push(
      missing.length <= 3
        ? `I still need: ${names}.`
        : `I still need ${missing.length} details, starting with ${names}.`,
    );
  }
  if (sensitive.length > 0) {
    parts.push(
      `${sensitive.length === 1 ? 'One field holds' : `${sensitive.length} fields hold`} sensitive information, so I will ask you before entering it.`,
    );
  }
  if (ambiguous.length > 0) {
    parts.push(
      `I am unsure about ${ambiguous.length === 1 ? 'one field' : `${ambiguous.length} fields`} and would like you to confirm.`,
    );
  }
  if (never.length > 0) {
    parts.push('There are password or card fields, which I never fill.');
  }
  return parts.join(' ');
}
