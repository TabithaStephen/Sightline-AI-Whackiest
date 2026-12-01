import type { ValueFormat } from '@sightline/vault/contracts';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** '1998-03-14' → '14 March 1998'. Anything else is returned unchanged. */
export function naturalDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const month = MONTHS[Number(m[2]) - 1];
  return month ? `${Number(m[3])} ${month} ${m[1]}` : iso;
}

/** Spread characters so speech engines read them one at a time: '73' → '7 3'. */
export function spellOut(s: string): string {
  return s.replace(/\s+/g, '').split('').join(' ');
}

const MASK_CHARS = /[•*●]/;

export function isMasked(display: string | null | undefined): boolean {
  return !!display && MASK_CHARS.test(display);
}

/** '••••••73' → 'ending in 7 3' (per database/INTEGRATION.md). */
export function speakMasked(display: string): string {
  const tail = display.replace(/[•*●]/g, '').trim();
  return tail ? `ending in ${spellOut(tail)}` : 'hidden';
}

/** How a stored value should be spoken. */
export function speakValue(display: string | null, format: ValueFormat | undefined, masked = false): string {
  if (display == null || display === '') return 'not set';
  if (masked || isMasked(display)) return speakMasked(display);
  if (format === 'date') return naturalDate(display);
  if (format === 'tel') return spellOut(display.replace(/^\+/, 'plus '));
  return display;
}

/** How a stored value should be shown on screen (large text). */
export function showValue(display: string | null, format: ValueFormat | undefined): string {
  if (display == null || display === '') return 'Not set';
  if (format === 'date') return naturalDate(display);
  return display;
}

/**
 * Recovery code 'ABCDE-12345-…' → spoken group by group, character by character:
 * 'Group 1: A, B, C, D, E. Group 2: …'
 */
export function speakRecoveryCode(code: string): string {
  return code
    .split('-')
    .map((g, i) => `Group ${i + 1}: ${g.split('').join(', ')}.`)
    .join(' ');
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Natural list: ['a','b','c'] → 'a, b and c'. */
export function listJoin(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

export function relativeTime(iso: string, now = Date.now()): string {
  const diff = Math.round((now - Date.parse(iso)) / 1000);
  if (!Number.isFinite(diff)) return '';
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${plural(Math.floor(diff / 60), 'minute')} ago`;
  if (diff < 86400) return `${plural(Math.floor(diff / 3600), 'hour')} ago`;
  return new Date(iso).toLocaleString();
}

export const CATEGORY_LABELS: Record<string, string> = {
  identity: 'Identity',
  contact: 'Contact',
  address: 'Address',
  travel: 'Travel preferences',
  emergency: 'Emergency contact',
  documents: 'Travel and ID documents',
  custom: 'Other details',
};

export const CATEGORY_ORDER = ['identity', 'contact', 'address', 'travel', 'emergency', 'documents', 'custom'] as const;
