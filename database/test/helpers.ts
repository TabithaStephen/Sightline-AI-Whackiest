import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Vault, type DeviceKeyProtector, type DriverName, type VaultOptions } from '../src';

/** CI runs the suite twice: node:sqlite and better-sqlite3 (the driver Electron ships). */
export const TEST_DRIVER = (process.env.SIGHTLINE_TEST_DRIVER ?? 'node:sqlite') as DriverName;

export const FAST_KDF = { N: 2 ** 10, r: 8, p: 1 };
export const PIN = '482915';

export class Clock {
  t = new Date('2026-12-01T10:00:00.000Z').getTime();
  now = () => new Date(this.t);
  advance(ms: number) {
    this.t += ms;
  }
}

/** Stand-in for the OS keychain: AES with a key that lives only in this process. */
export function fakeKeychain(): DeviceKeyProtector {
  const k = randomBytes(32);
  return {
    name: 'fake-keychain',
    protect(data) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', k, iv);
      const ct = Buffer.concat([c.update(data), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), ct]);
    },
    unprotect(blob) {
      const d = createDecipheriv('aes-256-gcm', k, blob.subarray(0, 12));
      d.setAuthTag(blob.subarray(12, 28));
      return Buffer.concat([d.update(blob.subarray(28)), d.final()]);
    },
  };
}

export function tmpDbPath(): string {
  return join(mkdtempSync(join(tmpdir(), 'sightline-')), 'vault.db');
}

export async function newVault(opts: Partial<VaultOptions> = {}) {
  const clock = new Clock();
  const vault = Vault.open({ path: ':memory:', driver: TEST_DRIVER, kdf: FAST_KDF, now: clock.now, ...opts });
  const { profileId, recoveryCode } = await vault.setup({ pin: PIN, profileName: 'Priya' });
  return { vault, clock, profileId, recoveryCode };
}

/** The demo profile from Concept Doc §9. */
export function fillDemoProfile(vault: Vault, profileId: string) {
  const set = (key: string, value: string) => vault.setField({ profileId, key, value, source: 'setup' });
  set('identity.given_name', 'Priya');
  set('identity.family_name', 'Raman');
  set('identity.date_of_birth', '14/03/1998');
  set('contact.phone', '+91 98450 12345');
  set('contact.email', 'Priya.Raman@example.com');
  set('travel.seat_preference', 'aisle');
  set('documents.passport_number', 'Z4829173');
  set('documents.passport_expiry', '2031-08-30');
}

export async function rejectsWith(p: Promise<unknown> | (() => unknown), code: string): Promise<void> {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e: any) {
    if (e?.code === code) return;
    throw new Error(`Expected ${code}, got ${e?.code ?? e}: ${e?.message}`);
  }
  throw new Error(`Expected ${code}, but it succeeded`);
}
