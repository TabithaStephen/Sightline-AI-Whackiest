import type { FormField } from '../schemas/field.js';
import type { AiFieldDescriptor } from './contracts-mirror.js';
import { analyseFields, normalise } from '../services/classifier.js';
import { isBlockedKey, UNMAPPED_CATEGORIES, vaultKeyFor } from './keymap.js';
import { explanationForCategory } from '../services/explain.js';

/**
 * Value-free matching between page fields and vault catalog keys.
 *
 * describeProfileForAI() hands over keys, labels and hasValue — never values —
 * so nothing in this module can see or leak a profile value. Values exist only
 * inside revealForFill(), in the main process, after an approval.
 *
 * Deterministic first, exactly as the concept document requires: autocomplete
 * attribute, then the backend's own classifier, then the catalog's own synonyms.
 * Whatever is left unresolved is what the LLM is asked about — with labels only.
 */
export interface KeyMatch {
  /** Browser-bridge reference for this field (selector / element id). */
  pageFieldRef: string;
  pageLabel: string | null;
  /** The vault catalog key, or null when nothing matched. */
  fieldKey: string | null;
  category: string;
  confidence: number;
  matchedBy: 'autocomplete' | 'classifier' | 'catalog_synonym' | 'unresolved';
  /** True when the vault holds a value for this key. */
  hasValue: boolean;
  sensitivity: 'standard' | 'sensitive' | 'blocked';
  /** Why there is nothing to fill, when that is the case. */
  unavailableReason: 'blocked' | 'journey_specific' | 'no_catalog_key' | 'no_value' | null;
  /** Plain-language sentence about this field, safe to speak. */
  explanation: string;
}

export interface MatchResult {
  matches: KeyMatch[];
  /** Standard keys with values — eligible for a single fill_batch approval. */
  standardKeysWithValues: string[];
  /** Sensitive keys with values — each needs its own sensitive_field approval. */
  sensitiveKeysWithValues: string[];
  /** Fields the user must supply: no key, no value, or journey-specific. */
  needsUserInput: KeyMatch[];
  /** Blocked fields. Never filled, under any approval. */
  blocked: KeyMatch[];
  /** Fields for the LLM to help with. Labels only — no values, ever. */
  unresolvedForAi: Array<{
    pageFieldRef: string;
    label: string | null;
    placeholder: string | null;
    inputType: string;
  }>;
}

/** Last-resort match against the catalog's own synonym and label lists. */
function matchByCatalogSynonym(
  field: FormField,
  descriptors: AiFieldDescriptor[],
): AiFieldDescriptor | null {
  const haystacks = [field.label, field.ariaLabel, field.name, field.placeholder]
    .filter((t): t is string => !!t && t.trim().length > 0)
    .map(normalise);
  if (haystacks.length === 0) return null;

  for (const d of descriptors) {
    const candidates = [d.label, ...d.synonyms].map(normalise).filter(Boolean);
    for (const c of candidates) {
      if (c.length < 4) continue;
      if (haystacks.some((h) => h === c || h.includes(` ${c} `) || h.startsWith(`${c} `) || h.endsWith(` ${c}`))) {
        return d;
      }
    }
  }
  return null;
}

export function matchPageFieldsToVault(
  fields: FormField[],
  descriptors: AiFieldDescriptor[],
): MatchResult {
  const byKey = new Map(descriptors.map((d) => [d.key, d]));
  const analyses = analyseFields(fields);
  const analysisById = new Map(analyses.map((a) => [a.fieldId, a]));

  const matches: KeyMatch[] = [];

  for (const field of fields) {
    const analysis = analysisById.get(field.id);
    if (!analysis) continue;

    let fieldKey = vaultKeyFor(analysis.category);
    let matchedBy: KeyMatch['matchedBy'] =
      analysis.matchSource === 'autocomplete_attribute' ? 'autocomplete' : 'classifier';

    // Fall back to the catalog's own synonyms when our classifier found nothing.
    if (!fieldKey) {
      const viaCatalog = matchByCatalogSynonym(field, descriptors);
      if (viaCatalog) {
        fieldKey = viaCatalog.key;
        matchedBy = 'catalog_synonym';
      }
    }

    const descriptor = fieldKey ? byKey.get(fieldKey) : undefined;
    const blocked = isBlockedKey(fieldKey) || analysis.sensitivity === 'never_fill';

    let sensitivity: KeyMatch['sensitivity'];
    if (blocked) sensitivity = 'blocked';
    else if (descriptor?.sensitivity === 'sensitive' || analysis.sensitivity === 'sensitive') {
      sensitivity = 'sensitive';
    } else sensitivity = 'standard';

    const hasValue = !blocked && !!descriptor?.hasValue;

    let unavailableReason: KeyMatch['unavailableReason'] = null;
    if (blocked) unavailableReason = 'blocked';
    else if (!fieldKey) {
      unavailableReason =
        UNMAPPED_CATEGORIES[analysis.category] === 'journey' ? 'journey_specific' : 'no_catalog_key';
    } else if (!hasValue) unavailableReason = 'no_value';

    matches.push({
      pageFieldRef: field.id,
      pageLabel: field.label ?? null,
      fieldKey: blocked ? null : fieldKey,
      category: analysis.category,
      confidence: fieldKey ? analysis.confidence : 0,
      matchedBy: fieldKey ? matchedBy : 'unresolved',
      hasValue,
      sensitivity,
      unavailableReason,
      explanation: analysis.explanation,
    });
  }

  const standardKeysWithValues = [
    ...new Set(
      matches
        .filter((m) => m.hasValue && m.sensitivity === 'standard' && m.fieldKey)
        .map((m) => m.fieldKey as string),
    ),
  ];
  const sensitiveKeysWithValues = [
    ...new Set(
      matches
        .filter((m) => m.hasValue && m.sensitivity === 'sensitive' && m.fieldKey)
        .map((m) => m.fieldKey as string),
    ),
  ];

  return {
    matches,
    standardKeysWithValues,
    sensitiveKeysWithValues,
    needsUserInput: matches.filter(
      (m) =>
        m.unavailableReason === 'no_value' ||
        m.unavailableReason === 'journey_specific' ||
        m.unavailableReason === 'no_catalog_key',
    ),
    blocked: matches.filter((m) => m.sensitivity === 'blocked'),
    unresolvedForAi: matches
      .filter((m) => !m.fieldKey && m.sensitivity !== 'blocked')
      .map((m) => {
        const f = fields.find((x) => x.id === m.pageFieldRef);
        return {
          pageFieldRef: m.pageFieldRef,
          label: f?.label ?? null,
          placeholder: f?.placeholder ?? null,
          inputType: f?.inputType ?? 'text',
        };
      }),
  };
}

/** Narration for the match stage, for vault.log({ stage: 'match' }). */
export function matchNarration(result: MatchResult): string {
  const matched = result.matches.filter((m) => m.hasValue).length;
  const total = result.matches.length;
  const parts = [`This page has ${total} field${total === 1 ? '' : 's'}. I can fill ${matched} from your profile.`];
  if (result.sensitiveKeysWithValues.length > 0) {
    parts.push(
      `${result.sensitiveKeysWithValues.length} of them ${result.sensitiveKeysWithValues.length === 1 ? 'is' : 'are'} sensitive, so I will ask you separately.`,
    );
  }
  if (result.needsUserInput.length > 0) {
    parts.push(`I will need you to tell me ${result.needsUserInput.length} more.`);
  }
  if (result.blocked.length > 0) {
    parts.push('There are password or card fields, which I never fill.');
  }
  return parts.join(' ');
}

export { explanationForCategory };
