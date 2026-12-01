/** Value normalisation, validation and masking for profile details. */
import type { CatalogEntry } from './contracts';
import { VaultError } from './errors';

const MAX_LEN = 500;

export function luhnValid(digits: string): boolean {
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

/** Spoken or typed card numbers in the wrong field are still card numbers. */
export function looksLikeCardNumber(value: string): boolean {
  const digits = value.replace(/[\s-]/g, '');
  return /^\d{13,19}$/.test(digits) && luhnValid(digits);
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** Accepts YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY (Indian order). Returns YYYY-MM-DD. */
export function normalizeDate(raw: string): string | null {
  let y: number, m: number, d: number;
  let match = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (match) [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else {
    match = raw.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (!match) return null;
    [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  if (y < 1900 || y > 2100) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

export function normalizeValue(entry: CatalogEntry, raw: string): string {
  if (typeof raw !== 'string') throw new VaultError('INVALID_INPUT', 'Value must be text.');
  const v = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!v) throw new VaultError('INVALID_INPUT', `${entry.label} cannot be empty. Use deleteField to remove it.`);
  if (v.length > MAX_LEN) throw new VaultError('INVALID_INPUT', `${entry.label} is too long.`);
  if (looksLikeCardNumber(v))
    throw new VaultError('NEVER_STORE', 'That looks like a card number. Sightline never stores card details.');

  switch (entry.format) {
    case 'date': {
      const d = normalizeDate(v);
      if (!d) throw new VaultError('INVALID_INPUT', `${entry.label} should be a date like 1998-03-14 or 14/03/1998.`);
      return d;
    }
    case 'email': {
      const e = v.toLowerCase().replace(/\s/g, '');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new VaultError('INVALID_INPUT', `${entry.label} does not look like an email address.`);
      return e;
    }
    case 'tel': {
      const t = v.replace(/[\s().-]/g, '');
      if (!/^\+?\d{6,15}$/.test(t)) throw new VaultError('INVALID_INPUT', `${entry.label} should be 6 to 15 digits, optionally starting with +.`);
      return t;
    }
    case 'enum': {
      const hit = entry.enumValues.find((e) => e.toLowerCase() === v.toLowerCase());
      return hit ?? v; // free text allowed; canonical casing when it matches
    }
    case 'airport': {
      // Store IATA codes upper-case ("blr" -> "BLR"); free text otherwise.
      return /^[a-z]{3}$/i.test(v) ? v.toUpperCase() : v;
    }
    default:
      return v;
  }
}

/** "P1234567" -> "••••••67". Used for sensitive values on screen, in logs and summaries. */
export function maskValue(value: string): string {
  const chars = [...value];
  if (chars.length <= 4) return '••••';
  return '•'.repeat(Math.min(chars.length - 2, 8)) + chars.slice(-2).join('');
}

export function slugify(label: string): string {
  return label
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}
