/**
 * Website identity checks (Concept Doc §8 "checks the website's domain before
 * filling", §12 Scene 6 look-alike site, §15 phishing risk).
 *
 * Matching is on scheme + host + port. Hosts are compared in their ASCII
 * (punycode) form, which the WHATWG URL parser produces, so an IDN homograph
 * like "mаkemytrip.com" (Cyrillic а) never equals the real host.
 */

export interface ParsedSite {
  scheme: 'https' | 'http';
  host: string;
  port: string;
  origin: string;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export function isLocalHost(host: string): boolean {
  return LOCAL_HOSTS.has(host) || host.endsWith('.localhost');
}

/** Returns null for anything that is not an http(s) URL. */
export function parseSite(url: string): ParsedSite | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const scheme = u.protocol.replace(':', '');
  if (scheme !== 'https' && scheme !== 'http') return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return null;
  return { scheme, host, port: u.port, origin: `${scheme}://${host}${u.port ? `:${u.port}` : ''}` };
}

/** Plain http is only acceptable for the local demo site. */
export function isSecureEnough(site: ParsedSite): boolean {
  return site.scheme === 'https' || isLocalHost(site.host);
}

export function hostMatches(candidate: string, approvedHost: string, includeSubdomains: boolean): boolean {
  if (candidate === approvedHost) return true;
  return includeSubdomains && candidate.endsWith(`.${approvedHost}`);
}

// ── Look-alike detection ────────────────────────────────────────────────────
// Heuristic only: used to *explain* a refusal ("this looks like X but isn't"),
// never to *allow* a fill. Unknown hosts are refused regardless.

const MULTI_PART_SUFFIXES = new Set(['co.in', 'co.uk', 'com.au', 'org.in', 'net.in', 'gov.in', 'ac.in', 'co.jp']);

/** Rough registrable domain: "www.goindigo.co.in" -> "goindigo.co.in". */
export function registrableDomain(host: string): string {
  const parts = host.split('.');
  if (parts.length < 2) return host;
  const take = MULTI_PART_SUFFIXES.has(parts.slice(-2).join('.')) && parts.length >= 3 ? 3 : 2;
  return parts.slice(-take).join('.');
}

/** Brand label: "www.goindigo.co.in" -> "goindigo". */
export function siteName(host: string): string {
  return registrableDomain(host).split('.')[0];
}

/** Collapse common visual confusions so "rnakemytrip" ~ "makemytrip". */
export function skeleton(s: string): string {
  return s
    .toLowerCase()
    .replace(/^xn--/, '')
    .replace(/rn/g, 'm')
    .replace(/vv/g, 'w')
    .replace(/[0]/g, 'o')
    .replace(/[1l|i!]/g, 'l')
    .replace(/[5]/g, 's')
    .replace(/[3]/g, 'e')
    .replace(/[-_]/g, '');
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

/**
 * Does `candidate` look like it is imitating `approved`? True for
 * homoglyph/typo variants and for the approved brand embedded in a different
 * domain (e.g. "makemytrip.com.secure-login.net", "makemytrip-offers.com").
 */
export function looksLike(candidate: string, approved: string): boolean {
  if (candidate === approved) return false;
  // Another part of the same registered site (www. vs bare) is "unknown", not an imitation.
  if (registrableDomain(candidate) === registrableDomain(approved)) return false;
  const cName = siteName(candidate);
  const aName = siteName(approved);
  // Same brand label on a different suffix (example.co vs example.com).
  if (cName === aName) return true;
  if (candidate.startsWith('xn--') || candidate.includes('.xn--')) return true;
  if (aName.length >= 4 && candidate.includes(aName)) return true;
  const sc = skeleton(cName);
  const sa = skeleton(aName);
  if (sc === sa) return true;
  const threshold = sa.length >= 8 ? 2 : 1;
  return levenshtein(sc, sa) <= threshold;
}
