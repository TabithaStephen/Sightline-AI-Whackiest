/**
 * Encryption primitives for the Profile Vault.
 *
 * Model (envelope encryption):
 *   - A random 256-bit Data Encryption Key (DEK) encrypts every secret column
 *     with AES-256-GCM. Each ciphertext is bound to its row via AAD
 *     (e.g. "pf|<profileId>|<fieldKey>"), so ciphertexts cannot be swapped
 *     between rows or tables without failing authentication.
 *   - The DEK is never stored in plaintext. It is stored "wrapped" (encrypted)
 *     by one or more Key Encryption Keys (KEKs):
 *       * PIN       -> scrypt(PIN) mixed with a device secret held in the OS keychain
 *       * Recovery  -> scrypt(recovery code), shown once at setup
 *       * Device    -> OS keychain only (optional, for biometric unlock)
 *
 * Blob layout: [version:1][iv:12][tag:16][ciphertext:n]
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';

const BLOB_VERSION = 1;
const IV_LEN = 12;
const TAG_LEN = 16;
export const KEY_LEN = 32;

export interface KdfParams {
  N: number;
  r: number;
  p: number;
}

/** ~32 MiB, ~50-100 ms on a laptop. Tests pass a cheaper value. */
export const DEFAULT_KDF: KdfParams = { N: 2 ** 15, r: 8, p: 1 };

export class DecryptError extends Error {
  constructor() {
    super('Decryption failed (wrong key or tampered data)');
    this.name = 'DecryptError';
  }
}

export function randomKey(): Buffer {
  return randomBytes(KEY_LEN);
}

export function encrypt(key: Buffer, plaintext: string | Buffer, aad: string): Buffer {
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const data = typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext;
  const ct = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([Buffer.from([BLOB_VERSION]), iv, cipher.getAuthTag(), ct]);
}

export function decrypt(key: Buffer, blob: Buffer, aad: string): Buffer {
  if (blob.length < 1 + IV_LEN + TAG_LEN || blob[0] !== BLOB_VERSION) throw new DecryptError();
  const iv = blob.subarray(1, 1 + IV_LEN);
  const tag = blob.subarray(1 + IV_LEN, 1 + IV_LEN + TAG_LEN);
  const ct = blob.subarray(1 + IV_LEN + TAG_LEN);
  try {
    const d = createDecipheriv('aes-256-gcm', key, iv);
    d.setAAD(Buffer.from(aad, 'utf8'));
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]);
  } catch {
    throw new DecryptError();
  }
}

export function decryptString(key: Buffer, blob: Buffer, aad: string): string {
  const buf = decrypt(key, blob, aad);
  const s = buf.toString('utf8');
  buf.fill(0);
  return s;
}

export function scrypt(secret: string, salt: Buffer, params: KdfParams): Promise<Buffer> {
  const maxmem = 128 * params.N * params.r * 2;
  return new Promise((resolve, reject) =>
    scryptCb(secret.normalize('NFKC'), salt, KEY_LEN, { ...params, maxmem }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );
}

/** Combine a password-derived key with an optional device secret into one KEK. */
export function mixKeys(passwordKey: Buffer, deviceSecret: Buffer | null, info: string): Buffer {
  const ikm = deviceSecret ? Buffer.concat([passwordKey, deviceSecret]) : passwordKey;
  return Buffer.from(hkdfSync('sha256', ikm, Buffer.alloc(0), Buffer.from(info, 'utf8'), KEY_LEN));
}

export function zero(...bufs: (Buffer | null | undefined)[]): void {
  for (const b of bufs) b?.fill(0);
}

// Crockford base32, no I/L/O/U, so codes are easy to read aloud and type.
const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** 25-char recovery code (125 bits) formatted as 5 groups of 5. */
export function generateRecoveryCode(): string {
  const bytes = randomBytes(25);
  let out = '';
  for (let i = 0; i < 25; i++) out += B32[bytes[i] & 31];
  return out.match(/.{5}/g)!.join('-');
}

export function normalizeRecoveryCode(code: string): string {
  return code
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/[IL]/g, '1')
    .replace(/O/g, '0');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
