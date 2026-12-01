/** Tests for the pre-launch "must fix" hardening. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { bindAutoLockToSystem, checkKdf, describeKeychain, electronSafeStorageProtector, MIGRATIONS, openDatabase, Vault } from '../src';
import { encrypt, scrypt } from '../src/crypto';
import { FAST_KDF, PIN, TEST_DRIVER, fakeKeychain, fillDemoProfile, newVault, rejectsWith, tmpDbPath } from './helpers';

const SITE = 'https://www.skybook.in/booking/passenger';

describe('driver', () => {
  it('runs on the requested driver (CI must not silently fall back)', async () => {
    const { vault } = await newVault();
    if (process.env.SIGHTLINE_TEST_DRIVER) assert.equal(vault.driver, TEST_DRIVER);
  });
});

describe('PIN re-check before sensitive actions', () => {
  it('sensitive reveal needs a recent PIN; standard reveal does not', async () => {
    const { vault, profileId, clock } = await newVault();
    fillDemoProfile(vault, profileId);
    clock.advance(61_000); // setup's own verification window has passed
    assert.equal(vault.status().recentlyVerified, false);
    assert.equal(vault.revealField({ profileId, key: 'identity.given_name' }), 'Priya');
    await rejectsWith(() => vault.revealField({ profileId, key: 'documents.passport_number' }), 'REAUTH_REQUIRED');

    await rejectsWith(vault.reauthenticate('000000'), 'BAD_CREDENTIALS');
    const st = await vault.reauthenticate(PIN);
    assert.equal(st.recentlyVerified, true);
    assert.equal(vault.revealField({ profileId, key: 'documents.passport_number' }), 'Z4829173');

    clock.advance(61_000);
    await rejectsWith(() => vault.revealField({ profileId, key: 'documents.passport_number' }), 'REAUTH_REQUIRED');
  });

  it('wrong PINs during re-check count toward the back-off', async () => {
    const { vault } = await newVault();
    for (let i = 0; i < 4; i++) await rejectsWith(vault.reauthenticate('000000'), 'BAD_CREDENTIALS');
    await rejectsWith(vault.reauthenticate('000000'), 'RATE_LIMITED');
    await rejectsWith(vault.reauthenticate(PIN), 'RATE_LIMITED');
  });

  it('export and enabling device unlock need a recent PIN; lock clears it', async () => {
    const { vault, clock } = await newVault({ deviceProtector: fakeKeychain() });
    clock.advance(61_000);
    await rejectsWith(vault.exportBackup('correct horse battery'), 'REAUTH_REQUIRED');
    await rejectsWith(vault.setDeviceUnlock(true), 'REAUTH_REQUIRED');
    await vault.setDeviceUnlock(false); // turning it off is always allowed
    await vault.reauthenticate(PIN);
    await vault.exportBackup('correct horse battery');
    await vault.setDeviceUnlock(true);
    vault.lock();
    assert.equal(vault.status().recentlyVerified, false);
  });

  it('device unlock counts as verification only with a biometric prompt', async () => {
    const keychain = fakeKeychain();
    const { vault: noGate } = await newVault({ deviceProtector: keychain });
    await noGate.setDeviceUnlock(true);
    noGate.lock();
    assert.equal((await noGate.unlockWithDevice()).recentlyVerified, false);
    await rejectsWith(noGate.reauthenticateWithDevice(), 'DEVICE_UNLOCK_UNAVAILABLE');

    let ok = true;
    const { vault: gated, clock } = await newVault({ deviceProtector: fakeKeychain(), deviceUnlockGate: async () => { if (!ok) throw new Error('cancelled'); } });
    clock.advance(61_000);
    assert.equal((await gated.reauthenticateWithDevice()).recentlyVerified, true);
    clock.advance(61_000);
    ok = false;
    await rejectsWith(gated.reauthenticateWithDevice(), 'BAD_CREDENTIALS');
  });
});

describe('encrypted site metadata', () => {
  it('approving the same site twice keeps one row; display name survives updates', async () => {
    const { vault, profileId } = await newVault();
    vault.approveSite({ profileId, url: SITE, displayName: 'SkyBook' });
    vault.approveSite({ profileId, url: 'https://www.skybook.in/other', includeSubdomains: true });
    const sites = vault.listSites(profileId);
    assert.equal(sites.length, 1);
    assert.deepEqual([sites[0].displayName, sites[0].includeSubdomains, sites[0].origin], ['SkyBook', true, 'https://www.skybook.in']);
    const db = (vault as any).db;
    const row = db.prepare('SELECT * FROM approved_sites').get();
    assert.match(row.origin_index, /^[0-9a-f]{64}$/);
    assert.equal('host' in row, false);
  });

  it('sessions still expose origin/host to the backend after decryption', async () => {
    const { vault, profileId } = await newVault();
    vault.approveSite({ profileId, url: SITE });
    const { session } = vault.startSession({ profileId, url: SITE });
    assert.deepEqual([session.origin, session.host, session.status], ['https://www.skybook.in', 'www.skybook.in', 'active']);
    const bad = vault.startSession({ profileId, url: 'not a url' });
    assert.deepEqual([bad.session.origin, bad.session.status, bad.session.blockReason], ['', 'blocked', 'invalid']);
  });

  it('v1 -> v2 keeps an existing profile and its encrypted details', async () => {
    const path = tmpDbPath();
    const { db } = openDatabase(path, TEST_DRIVER);
    db.exec('PRAGMA foreign_keys = ON');
    db.exec(MIGRATIONS[0].sql);
    db.exec('PRAGMA user_version = 1');
    // Fake v1 data: a profile and an approved site in the old plaintext shape.
    db.prepare("INSERT INTO profiles (id, display_name, is_default, created_at, updated_at) VALUES ('p1', 'Old', 1, 'x', 'x')").run();
    db.prepare("INSERT INTO approved_sites (profile_id, scheme, host, port, approved_at) VALUES ('p1', 'https', 'www.skybook.in', '', 'x')").run();
    db.close();
    const v = Vault.open({ path, driver: TEST_DRIVER, kdf: FAST_KDF });
    const raw = (v as any).db;
    assert.equal(Number(raw.prepare('SELECT COUNT(*) AS n FROM profiles').get().n), 1);
    assert.equal(Number(raw.prepare('SELECT COUNT(*) AS n FROM approved_sites').get().n), 0);
    assert.equal(Number(raw.prepare('PRAGMA user_version').get().user_version), MIGRATIONS[MIGRATIONS.length - 1].version);
    v.close();
    assert.ok(!readFileSync(path).toString('latin1').includes('www.skybook.in'), 'old plaintext host must be gone (secure_delete)');
  });
});

describe('backup import safety', () => {
  async function craftBackup(kdf: unknown, payload: unknown, saltBytes = 16) {
    const salt = randomBytes(saltBytes);
    const realKdf = checkKdf(kdf) ?? FAST_KDF;
    const k = await scrypt('correct horse battery', salt, realKdf);
    return JSON.stringify({ format: 'sightline-vault-backup', version: 1, kdf, salt: salt.toString('base64'),
      data: encrypt(k, JSON.stringify(payload), 'backup|v1').toString('base64') });
  }

  it('refuses backups that ask for dangerous scrypt settings, without hanging', async () => {
    const { vault } = await newVault();
    for (const kdf of [{ N: 2 ** 30, r: 8, p: 1 }, { N: 2 ** 15, r: 1024, p: 1 }, { N: 2 ** 15, r: 8, p: 64 }, { N: 3000, r: 8, p: 1 }, 'x', null]) {
      const t = Date.now();
      const backup = await craftBackup(kdf, { profiles: [] });
      await rejectsWith(vault.importBackup({ backup, passphrase: 'correct horse battery' }), 'BACKUP_INVALID');
      assert.ok(Date.now() - t < 2000, `took too long for ${JSON.stringify(kdf)}`);
    }
  });

  it('refuses oversized files, bad salts and malformed contents', async () => {
    const { vault } = await newVault();
    await rejectsWith(vault.importBackup({ backup: 'x'.repeat(11 * 1024 * 1024), passphrase: 'x' }), 'BACKUP_INVALID');
    await rejectsWith(vault.importBackup({ backup: await craftBackup(FAST_KDF, { profiles: [] }, 4), passphrase: 'correct horse battery' }), 'BACKUP_INVALID');
    for (const payload of [
      { profiles: [] },
      { profiles: [{ id: "x'); DROP TABLE profiles;--", displayName: 'A', fields: [] }] },
      { profiles: [{ id: '0b8f9a3e-1111-4222-8333-444455556666', displayName: 'A', fields: [{ key: 1, value: 'x' }] }] },
      { profiles: [{ id: '0b8f9a3e-1111-4222-8333-444455556666', displayName: 'A' }], customCatalog: [{ key: 'custom.x', label: 'X', category: 'blocked' }] },
    ]) {
      await rejectsWith(vault.importBackup({ backup: await craftBackup(FAST_KDF, payload), passphrase: 'correct horse battery' }), 'BACKUP_INVALID');
    }
    // A blocked detail smuggled into a valid-looking backup is still refused, and nothing changes.
    const before = vault.listProfiles();
    const smuggled = await craftBackup(FAST_KDF, { profiles: [{ id: '0b8f9a3e-1111-4222-8333-444455556666', displayName: 'A', fields: [{ key: 'blocked.card_number', value: '4111111111111111' }] }] });
    await rejectsWith(vault.importBackup({ backup: smuggled, passphrase: 'correct horse battery' }), 'NEVER_STORE');
    assert.deepEqual(vault.listProfiles(), before);
  });

  it('a tampered vault file cannot make unlock hang', async () => {
    const path = tmpDbPath();
    const v = Vault.open({ path, driver: TEST_DRIVER, kdf: FAST_KDF });
    await v.setup({ pin: PIN, profileName: 'Priya' });
    (v as any).db.prepare('UPDATE vault_meta SET kdf_params = ?').run(JSON.stringify({ N: 2 ** 30, r: 8, p: 1 }));
    v.lock();
    await rejectsWith(v.unlockWithPin(PIN), 'INTERNAL');
    v.close();
  });
});

describe('OS integration', () => {
  const fakeSafeStorage = (backend?: string, available = true) => ({
    isEncryptionAvailable: () => available,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString(),
    ...(backend ? { getSelectedStorageBackend: () => backend } : {}),
  });

  it('treats Linux basic_text as no keychain', () => {
    assert.equal(describeKeychain(fakeSafeStorage('basic_text'), 'linux').secure, false);
    assert.equal(describeKeychain(fakeSafeStorage('gnome_libsecret'), 'linux').secure, true);
    assert.equal(describeKeychain(fakeSafeStorage(), 'win32').secure, true);
    assert.equal(describeKeychain(fakeSafeStorage(undefined, false), 'darwin').secure, false);
    assert.equal(electronSafeStorageProtector(fakeSafeStorage('basic_text'), 'linux'), null);
    assert.ok(electronSafeStorageProtector(fakeSafeStorage('kwallet5'), 'linux'));
  });

  it('warns the user when there is no keychain', async () => {
    const { vault: weak } = await newVault();
    assert.match(weak.status().warnings[0], /no secure keychain/);
    const { vault: strong } = await newVault({ deviceProtector: fakeKeychain() });
    assert.deepEqual(strong.status().warnings, []);
  });

  it('locks when the computer sleeps or the screen locks', async () => {
    for (const event of ['suspend', 'lock-screen', 'shutdown']) {
      const { vault } = await newVault();
      const pm = new EventEmitter();
      const off = bindAutoLockToSystem(pm, vault);
      pm.emit('resume');
      assert.equal(vault.isUnlocked(), true);
      pm.emit(event);
      assert.equal(vault.isUnlocked(), false, event);
      off();
      assert.equal(pm.listenerCount(event), 0);
    }
  });
});
