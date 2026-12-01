import type { FieldCategory, Sensitivity } from '../schemas/field.js';

/**
 * Credential-class categories. These are NEVER stored, previewed or filled, no
 * matter what any user, page or approval request says. There is no code path
 * that can release a value for one of these.
 */
export const NEVER_FILL_CATEGORIES = new Set<FieldCategory>([
  'password',
  'otp',
  'cvv',
  'card_number',
  'card_expiry',
  'security_code',
]);

/**
 * Sensitive identity categories. A value here is masked in previews and
 * requires explicit, per-use approval before it is ever released.
 */
export const SENSITIVE_CATEGORIES = new Set<FieldCategory>([
  'passport_number',
  'passport_expiry',
  'government_id',
]);

export function sensitivityOf(category: FieldCategory): Sensitivity {
  if (NEVER_FILL_CATEGORIES.has(category)) return 'never_fill';
  if (SENSITIVE_CATEGORIES.has(category)) return 'sensitive';
  return 'standard';
}

export function isNeverFillable(category: FieldCategory): boolean {
  return NEVER_FILL_CATEGORIES.has(category);
}

export function requiresExplicitApproval(category: FieldCategory): boolean {
  return SENSITIVE_CATEGORIES.has(category);
}

/** Masks a value for display. Keeps at most the last 4 characters. */
export function maskValue(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= 4) return '•'.repeat(Math.max(trimmed.length, 4));
  return '•'.repeat(Math.max(trimmed.length - 4, 4)) + trimmed.slice(-4);
}
