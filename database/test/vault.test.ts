import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it, mock } from 'node:test';
import {
  createVaultBridge,
} from '../src/ipc/preload';
import { registerVaultIpc, RENDERER_METHODS, Vault, vaultChannel } from '../src';
import { Clock, FAST_KDF, PIN, TEST_DRIVER, fakeKeychain, fillDemoProfile, newVault, rejectsWith, tmpDbPath } from './helpers';

const SITE = 'https://www.skybook.in/booking/passenger';

describe('lifecycle & keys', () => {
  it('sets up once, returns a readable recovery code', async () => {
    const { vault, recoveryCode } = await newVault();
    assert.match(recoveryCode, /^[0-9A-Z]{5}(-[0-9A-Z]{5}){4}$/);
    assert.equal(vault.status().initialized, true);
    assert.equal(vault.status().unlocked, true);
    await rejectsWith(vault.setup({ pin: PIN, profileName: 'x' }), 'ALREADY_INITIALIZED');
  });

  it('rejects weak PINs', async () => {
    const vault = Vault.open({ path: ':memory:', driver: TEST_DRIVER, kdf: FAST_KDF });
    await rejectsWith(vault.setup({ pin: '1234', profileName: 'x' }), 'INVALID_INPUT');
    await rejectsWith(vault.setup({ pin: '111111', profileName: 'x' }), 'INVALID_INPUT');
  });

  it('locks, refuses access while locked, unlocks with PIN', async () => {
    const { vault, profileId } = await newVault();
    vault.lock();
    await rejectsWith(() => vault.listFields(profileId), 'LOCKED');
    await vault.unlockWithPin(PIN);
    assert.deepEqual(vault.listFields(profileId), []);
  });

  it('backs off after repeated wrong PINs', async () => {
    const { vault, clock } = await newVault();
    vault.lock();
    for (let i = 0; i < 4; i++) await rejectsWith(vault.unlockWithPin('000000'), 'BAD_CREDENTIALS');
    await rejectsWith(vault.unlockWithPin('000000'), 'RATE_LIMITED');
    await rejectsWith(vault.unlockWithPin(PIN), 'RATE_LIMITED'); // even the right PIN waits
    assert.ok(vault.status().lockedUntil);
    clock.advance(31_000);
    await vault.unlockWithPin(PIN);
    assert.equal(vault.status().lockedUntil, null);
  });

  it('recovers with the recovery code (forgiving format) and sets a new PIN', async () => {
    const { vault, recoveryCode } = await newVault();
    vault.lock();
    await vault.recoverWithCode({ recoveryCode: recoveryCode.toLowerCase().replace(/-/g, ' '), newPin: '730261' });
    vault.lock();
    await rejectsWith(vault.unlockWithPin(PIN), 'BAD_CREDENTIALS');
    await vault.unlockWithPin('730261');
  });

  it('changes PIN', async () => {
    const { vault } = await newVault();
    await rejectsWith(vault.changePin({ oldPin: '999999', newPin: '730261' }), 'BAD_CREDENTIALS');
    await vault.changePin({ oldPin: PIN, newPin: '730261' });
    vault.lock();
    await vault.unlockWithPin('730261');
  });

  it('auto-locks after inactivity and notifies listeners', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const { vault } = await newVault();
    vault.setAutoLockMinutes(2);
    const onLock = mock.fn();
    vault.onLock(onLock);
    t.mock.timers.tick(119_000);
    assert.equal(vault.isUnlocked(), true);
    t.mock.timers.tick(2_000);
    assert.equal(vault.isUnlocked(), false);
    assert.equal(onLock.mock.callCount(), 1);
  });

  it('device keychain: PIN is bound to the device; biometric unlock works when enabled', async () => {
    const path = tmpDbPath();
    const keychain = fakeKeychain();
    let gateCalls = 0;
    const v1 = Vault.open({ path, driver: TEST_DRIVER, kdf: FAST_KDF, deviceProtector: keychain, deviceUnlockGate: async () => { gateCalls++; } });
    const { recoveryCode } = await v1.setup({ pin: PIN, profileName: 'Priya' });
    await rejectsWith(v1.unlockWithDevice(), 'DEVICE_UNLOCK_UNAVAILABLE');
    await v1.setDeviceUnlock(true);
    v1.lock();
    await v1.unlockWithDevice();
    assert.equal(gateCalls, 1);
    v1.close();

    // Copy of the DB file on a machine without the keychain: PIN alone is useless.
    const stolen = Vault.open({ path, driver: TEST_DRIVER, kdf: FAST_KDF });
    await rejectsWith(stolen.unlockWithPin(PIN), 'DEVICE_UNLOCK_UNAVAILABLE');
    // ...but the recovery code still works (new machine scenario).
    await stolen.recoverWithCode({ recoveryCode, newPin: '730261' });
    stolen.close();
  });

  it('survives reopen: migrations are idempotent and data persists', async () => {
    const path = tmpDbPath();
    const v1 = Vault.open({ path, driver: TEST_DRIVER, kdf: FAST_KDF });
    const { profileId } = await v1.setup({ pin: PIN, profileName: 'Priya' });
    v1.setField({ profileId, key: 'identity.given_name', value: 'Priya', source: 'setup' });
    v1.close();
    const v2 = Vault.open({ path, driver: TEST_DRIVER, kdf: FAST_KDF });
    await v2.unlockWithPin(PIN);
    assert.equal(v2.listFields(profileId)[0].display, 'Priya');
    v2.close();
  });
});

describe('profile vault', () => {
  it('stores values encrypted at rest', async () => {
    const path = tmpDbPath();
    const vault = Vault.open({ path, driver: TEST_DRIVER, kdf: FAST_KDF });
    const { profileId } = await vault.setup({ pin: PIN, profileName: 'Me' });
    fillDemoProfile(vault, profileId);
    vault.log({ profileId, stage: 'read', message: 'Hello Priya Raman' });
    vault.approveSite({ profileId, url: SITE, displayName: 'SkyBook' });
    vault.startSession({ profileId, url: 'https://www.skyb00k.in/pay' });
    vault.close();
    const raw = readFileSync(path).toString('latin1');
    for (const secret of ['Priya', 'Raman', 'Z4829173', '9845012345', 'example.com', 'skybook', 'SkyBook', 'skyb00k'])
      assert.ok(!raw.includes(secret), `"${secret}" found in plaintext in the DB file`);
  });

  it('normalises values (dates, phones, emails, enums)', async () => {
    const { vault, profileId } = await newVault();
    fillDemoProfile(vault, profileId);
    const byKey = Object.fromEntries(vault.listFields(profileId).map((f) => [f.key, f.display]));
    assert.equal(byKey['identity.date_of_birth'], '1998-03-14');
    assert.equal(byKey['contact.phone'], '+919845012345');
    assert.equal(byKey['contact.email'], 'priya.raman@example.com');
    assert.equal(byKey['travel.seat_preference'], 'Aisle');
    await rejectsWith(() => vault.setField({ profileId, key: 'identity.date_of_birth', value: '31/02/1998', source: 'typed' }), 'INVALID_INPUT');
  });

  it('masks sensitive details; reveal is explicit and logged', async () => {
    const { vault, profileId } = await newVault();
    fillDemoProfile(vault, profileId);
    const passport = vault.listFields(profileId).find((f) => f.key === 'documents.passport_number')!;
    assert.equal(passport.masked, true);
    assert.equal(passport.display, '••••••73');
    assert.equal(vault.revealField({ profileId, key: 'documents.passport_number' }), 'Z4829173');
    assert.ok(vault.listActivity({ profileId }).some((a) => a.message === 'Showed your passport number on screen.'));
  });

  it('never stores passwords, cards, OTPs or Aadhaar — in TS and in SQL', async () => {
    const { vault, profileId } = await newVault();
    for (const key of ['blocked.password', 'blocked.card_number', 'blocked.one_time_code', 'blocked.aadhaar_number'])
      await rejectsWith(() => vault.setField({ profileId, key, value: 'whatever', source: 'typed' }), 'NEVER_STORE');
    await rejectsWith(() => vault.setField({ profileId, key: 'travel.frequent_flyer_number', value: '4111 1111 1111 1111', source: 'voice' }), 'NEVER_STORE');
    await rejectsWith(() => vault.addCustomField({ label: 'Credit card number' }), 'NEVER_STORE');
    await rejectsWith(() => vault.addCustomField({ label: 'Bank OTP' }), 'NEVER_STORE');
    // Bypass TypeScript entirely: the trigger still refuses.
    const db = (vault as any).db;
    assert.throws(() => db.prepare(
      "INSERT INTO profile_fields (profile_id, field_key, value_enc, sensitivity, source, created_at, updated_at) VALUES (?, 'blocked.password', x'00', 'sensitive', 'typed', 'x', 'x')",
    ).run(profileId), /SIGHTLINE_NEVER_STORE/);
  });

  it('sensitive details cannot be downgraded', async () => {
    const { vault, profileId } = await newVault();
    const f = vault.setField({ profileId, key: 'documents.passport_number', value: 'Z4829173', source: 'typed', sensitivity: 'standard' });
    assert.equal(f.sensitivity, 'sensitive');
    const db = (vault as any).db;
    assert.throws(() => db.prepare("UPDATE profile_fields SET sensitivity = 'standard'").run(), /SIGHTLINE_SENSITIVITY_FLOOR/);
    // Standard details can be raised.
    assert.equal(vault.setField({ profileId, key: 'contact.phone', value: '9845012345', source: 'typed', sensitivity: 'sensitive' }).sensitivity, 'sensitive');
  });

  it('custom details from the missing-detail flow', async () => {
    const { vault, profileId } = await newVault();
    const e = vault.addCustomField({ label: 'Wheelchair model', category: 'travel' });
    assert.equal(e.key, 'custom.wheelchair_model');
    assert.equal(vault.addCustomField({ label: 'Wheelchair  model' }).key, e.key); // idempotent
    vault.setField({ profileId, key: e.key, value: 'Folding, 14 kg', source: 'form_prompt' });
    assert.equal(vault.listFields(profileId)[0].source, 'form_prompt');
  });

  it('AI view has keys and hasValue but never values', async () => {
    const { vault, profileId } = await newVault();
    fillDemoProfile(vault, profileId);
    const ai = vault.describeProfileForAI(profileId);
    const json = JSON.stringify(ai);
    for (const secret of ['Priya', 'Raman', 'Z4829173', '9845012345', '1998']) assert.ok(!json.includes(secret));
    assert.equal(ai.find((f) => f.key === 'identity.given_name')!.hasValue, true);
    assert.equal(ai.find((f) => f.key === 'travel.meal_preference')!.hasValue, false);
    assert.equal(vault.findByAutocomplete('section-pax shipping given-name')!.key, 'identity.given_name');
    assert.equal(vault.findByAutocomplete('cc-number')!.neverStore, true);
  });
});

describe('approved sites & look-alikes', () => {
  it('classifies sites', async () => {
    const { vault, profileId } = await newVault();
    vault.approveSite({ profileId, url: SITE, displayName: 'SkyBook' });
    vault.approveSite({ profileId, url: 'http://localhost:5173/' });
    const status = (url: string) => vault.checkSite({ profileId, url }).status;
    assert.equal(status('https://www.skybook.in/other/page?x=1'), 'approved');
    assert.equal(status('http://localhost:5173/flights'), 'approved');
    assert.equal(status('http://localhost:5174/flights'), 'unknown');
    assert.equal(status('https://skybook.in/'), 'unknown'); // same registered site, different host
    assert.equal(status('http://www.skybook.in/'), 'insecure');
    assert.equal(status('https://www.skyb00k.in/'), 'lookalike');
    assert.equal(status('https://www.skybook.com/'), 'lookalike');
    assert.equal(status('https://skybook.in.secure-pay.net/'), 'lookalike');
    assert.equal(status('https://www.skyb\u043e\u043ek.in/'), 'lookalike');
    assert.equal(status('https://irctc.co.in/'), 'unknown');
    assert.equal(status('file:///etc/passwd'), 'invalid');
    const la = vault.checkSite({ profileId, url: 'https://www.skyb00k.in/' });
    assert.equal(la.resembles, 'SkyBook');
    assert.match(la.explanation, /looks like SkyBook/);
    await rejectsWith(() => vault.approveSite({ profileId, url: 'http://evil.example/' }), 'INVALID_INPUT');
  });

  it('subdomain approval is opt-in', async () => {
    const { vault, profileId } = await newVault();
    vault.approveSite({ profileId, url: 'https://skybook.in', includeSubdomains: true });
    assert.equal(vault.checkSite({ profileId, url: 'https://book.skybook.in/x' }).status, 'approved');
    assert.equal(vault.checkSite({ profileId, url: 'https://evilskybook.in/x' }).status, 'lookalike');
  });
});

describe('approval-gated fill pipeline (Concept Doc §9 demo)', () => {
  async function demo() {
    const ctx = await newVault();
    fillDemoProfile(ctx.vault, ctx.profileId);
    ctx.vault.approveSite({ profileId: ctx.profileId, url: SITE, displayName: 'SkyBook' });
    const { session, site } = ctx.vault.startSession({ profileId: ctx.profileId, url: SITE, pageTitle: 'Passenger details – SkyBook' });
    assert.equal(site.status, 'approved');
    return { ...ctx, session };
  }
  const STANDARD = ['identity.given_name', 'identity.family_name', 'identity.date_of_birth', 'contact.phone', 'contact.email', 'travel.seat_preference'];

  it('previews: 6 of 8 fillable, passport needs its own approval, meal missing', async () => {
    const { vault, session } = await demo();
    const p = vault.previewFill({ sessionId: session.id, fieldKeys: [...STANDARD, 'documents.passport_number', 'travel.meal_preference'] });
    assert.equal(p.filter((x) => x.hasValue && !x.requiresSeparateApproval).length, 6);
    const passport = p.find((x) => x.key === 'documents.passport_number')!;
    assert.deepEqual([passport.requiresSeparateApproval, passport.display], [true, '••••••73']);
    assert.equal(p.find((x) => x.key === 'travel.meal_preference')!.hasValue, false);
    assert.equal(p.find((x) => x.key === 'identity.given_name')!.display, 'Priya');
    assert.equal(vault.getSessionPageTitle(session.id), 'Passenger details – SkyBook');
  });

  it('fills standard details with one batch approval, verifies and undoes', async () => {
    const { vault, session } = await demo();
    await rejectsWith(() => vault.recordApproval({ sessionId: session.id, kind: 'fill_batch', fieldKeys: [...STANDARD, 'documents.passport_number'], decision: 'approved', method: 'voice' }), 'INVALID_INPUT');
    const batch = vault.recordApproval({ sessionId: session.id, kind: 'fill_batch', fieldKeys: STANDARD, decision: 'approved', method: 'voice' });
    const r = vault.revealForFill({ sessionId: session.id, approvalId: batch.id, fieldKey: 'identity.given_name', pageFieldRef: '#firstName', pageLabel: 'First Name*', previousValue: '' });
    assert.equal(r.value, 'Priya');
    vault.markFillResult({ fillId: r.fillId, accepted: true });
    const r2 = vault.revealForFill({ sessionId: session.id, approvalId: batch.id, fieldKey: 'contact.phone', pageFieldRef: '#mobile', previousValue: '98' });
    vault.markFillResult({ fillId: r2.fillId, accepted: false, error: 'Enter a 10-digit mobile number' });
    assert.deepEqual(vault.undoFill(r2.fillId), { pageFieldRef: '#mobile', previousValue: '98' });
    // Not approved in this batch:
    await rejectsWith(() => vault.revealForFill({ sessionId: session.id, approvalId: batch.id, fieldKey: 'address.city', pageFieldRef: '#city' }), 'APPROVAL_REQUIRED');
    const summary = vault.sessionSummary(session.id);
    assert.deepEqual(summary.map((s) => [s.pageFieldRef, s.status]), [['#firstName', 'verified'], ['#mobile', 'undone']]);
    const log = vault.listActivity({ sessionId: session.id }).map((a) => a.message);
    assert.ok(log.includes('You approved filling 6 details.'));
    assert.ok(log.includes('Filling first name: Priya.'));
    assert.ok(log.includes('First name filled and confirmed.'));
    assert.ok(log.some((m) => m.startsWith('The website did not accept your phone number.')));
  });

  it('sensitive detail: separate, single-use, short-lived approval', async () => {
    const { vault, session, clock } = await demo();
    const batch = vault.recordApproval({ sessionId: session.id, kind: 'fill_batch', fieldKeys: STANDARD, decision: 'approved', method: 'tap' });
    await rejectsWith(() => vault.revealForFill({ sessionId: session.id, approvalId: batch.id, fieldKey: 'documents.passport_number', pageFieldRef: '#passport' }), 'APPROVAL_REQUIRED');

    const once = vault.recordApproval({ sessionId: session.id, kind: 'sensitive_field', fieldKeys: ['documents.passport_number'], decision: 'approved', method: 'voice' });
    const r = vault.revealForFill({ sessionId: session.id, approvalId: once.id, fieldKey: 'documents.passport_number', pageFieldRef: '#passport' });
    assert.equal(r.value, 'Z4829173');
    await rejectsWith(() => vault.revealForFill({ sessionId: session.id, approvalId: once.id, fieldKey: 'documents.passport_number', pageFieldRef: '#passport' }), 'APPROVAL_USED');

    const late = vault.recordApproval({ sessionId: session.id, kind: 'sensitive_field', fieldKeys: ['documents.passport_number'], decision: 'approved', method: 'voice' });
    clock.advance(61_000);
    await rejectsWith(() => vault.revealForFill({ sessionId: session.id, approvalId: late.id, fieldKey: 'documents.passport_number', pageFieldRef: '#passport' }), 'APPROVAL_EXPIRED');

    const no = vault.recordApproval({ sessionId: session.id, kind: 'sensitive_field', fieldKeys: ['documents.passport_number'], decision: 'denied', method: 'keyboard' });
    await rejectsWith(() => vault.revealForFill({ sessionId: session.id, approvalId: no.id, fieldKey: 'documents.passport_number', pageFieldRef: '#passport' }), 'APPROVAL_DENIED');

    // Masked in the summary and in every log line.
    assert.equal(vault.sessionSummary(session.id)[0].display, '••••••73');
    const all = JSON.stringify(vault.listActivity({}));
    assert.ok(!all.includes('Z4829173'));
    assert.ok(all.includes('Filling passport number: ••••••73.'));
  });

  it('approvals do not carry across sessions', async () => {
    const { vault, session, profileId } = await demo();
    const batch = vault.recordApproval({ sessionId: session.id, kind: 'fill_batch', fieldKeys: STANDARD, decision: 'approved', method: 'tap' });
    const other = vault.startSession({ profileId, url: SITE }).session;
    await rejectsWith(() => vault.revealForFill({ sessionId: other.id, approvalId: batch.id, fieldKey: 'identity.given_name', pageFieldRef: '#f' }), 'APPROVAL_REQUIRED');
    vault.endSession({ sessionId: session.id, status: 'completed' });
    await rejectsWith(() => vault.revealForFill({ sessionId: session.id, approvalId: batch.id, fieldKey: 'identity.given_name', pageFieldRef: '#f' }), 'SESSION_CLOSED');
  });

  it('look-alike site: session is blocked and nothing can be approved or filled', async () => {
    const { vault, profileId } = await demo();
    const { session, site } = vault.startSession({ profileId, url: 'https://www.skyb00k.in/booking' });
    assert.equal(site.status, 'lookalike');
    assert.equal(session.status, 'blocked');
    await rejectsWith(() => vault.recordApproval({ sessionId: session.id, kind: 'fill_batch', fieldKeys: STANDARD, decision: 'approved', method: 'voice' }), 'SITE_NOT_APPROVED');
    assert.match(vault.listActivity({ sessionId: session.id })[0].message, /looks like SkyBook/);
  });

  it('revoking a site mid-session stops filling immediately', async () => {
    const { vault, session, profileId } = await demo();
    const batch = vault.recordApproval({ sessionId: session.id, kind: 'fill_batch', fieldKeys: STANDARD, decision: 'approved', method: 'tap' });
    vault.revokeSite(vault.listSites(profileId)[0].id);
    await rejectsWith(() => vault.revealForFill({ sessionId: session.id, approvalId: batch.id, fieldKey: 'identity.given_name', pageFieldRef: '#f' }), 'SITE_NOT_APPROVED');
    assert.equal(vault.checkSite({ profileId, url: SITE }).status, 'revoked');
  });

  it('final-action approval is logged but never reveals anything', async () => {
    const { vault, session } = await demo();
    const fin = vault.recordApproval({ sessionId: session.id, kind: 'final_action', decision: 'approved', method: 'voice' });
    await rejectsWith(() => vault.revealForFill({ sessionId: session.id, approvalId: fin.id, fieldKey: 'identity.given_name', pageFieldRef: '#f' }), 'APPROVAL_REQUIRED');
    assert.equal(vault.listActivity({ sessionId: session.id, importance: 'key' })[0].stage, 'final_action');
  });
});

describe('activity log', () => {
  it('scrubs sensitive values from backend narration and filters by importance', async () => {
    const { vault, profileId } = await newVault();
    fillDemoProfile(vault, profileId);
    vault.log({ profileId, stage: 'read', importance: 'detail', message: 'Your passport Z4829173 matches.' });
    vault.log({ profileId, stage: 'match', importance: 'key', message: 'Matched date of birth.' });
    const all = vault.listActivity({ profileId });
    assert.equal(all[1].message, 'Your passport ••••••73 matches.');
    assert.deepEqual(vault.listActivity({ profileId, importance: 'key' }).map((a) => a.message).slice(0, 1), ['Matched date of birth.']);
    vault.clearActivity({ profileId });
    assert.equal(vault.listActivity({ profileId }).length, 0);
  });
});

describe('settings, profiles, backup, wipe', () => {
  it('accessibility settings with defaults and validation', async () => {
    const { vault, profileId } = await newVault();
    assert.equal(vault.getSettings(profileId).narrationLevel, 'full');
    assert.equal(vault.updateSettings({ profileId, patch: { fontScale: 2, narrationLevel: 'key' } }).fontScale, 2);
    await rejectsWith(() => vault.updateSettings({ profileId, patch: { fontScale: 9 } }), 'INVALID_INPUT');
  });

  it('multiple profiles; cannot delete the last one', async () => {
    const { vault, profileId } = await newVault();
    const amma = vault.createProfile('Amma');
    assert.equal(vault.listProfiles().length, 2);
    vault.deleteProfile(profileId);
    assert.equal(vault.getDefaultProfileId(), amma.id);
    await rejectsWith(() => vault.deleteProfile(amma.id), 'INVALID_INPUT');
  });

  it('exports and restores an encrypted backup on a new vault', async () => {
    const { vault, profileId } = await newVault();
    fillDemoProfile(vault, profileId);
    const custom = vault.addCustomField({ label: 'Wheelchair model' });
    vault.setField({ profileId, key: custom.key, value: 'Folding', source: 'typed' });
    vault.approveSite({ profileId, url: SITE, displayName: 'SkyBook' });
    vault.updateSettings({ profileId, patch: { voiceRate: 1.4 } });
    const backup = await vault.exportBackup('correct horse battery');
    assert.ok(!backup.includes('Priya'));

    const { vault: fresh } = await newVault();
    await rejectsWith(fresh.importBackup({ backup, passphrase: 'wrong passphrase' }), 'BACKUP_INVALID');
    await fresh.importBackup({ backup, passphrase: 'correct horse battery' });
    assert.equal(fresh.getDefaultProfileId(), profileId);
    assert.equal(fresh.revealField({ profileId, key: 'documents.passport_number' }), 'Z4829173');
    assert.equal(fresh.listFields(profileId).find((f) => f.key === custom.key)!.display, 'Folding');
    assert.equal(fresh.checkSite({ profileId, url: SITE }).status, 'approved');
    assert.equal(fresh.getSettings(profileId).voiceRate, 1.4);
  });

  it('wipe deletes everything, even when locked', async () => {
    const { vault, profileId } = await newVault();
    fillDemoProfile(vault, profileId);
    vault.lock();
    await rejectsWith(() => vault.wipe({ confirm: 'yes' as any }), 'INVALID_INPUT');
    vault.wipe({ confirm: 'DELETE EVERYTHING' });
    assert.equal(vault.status().initialized, false);
    const db = (vault as any).db;
    for (const t of ['profiles', 'profile_fields', 'activity_log', 'vault_meta'])
      assert.equal(Number(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n), 0);
    await vault.setup({ pin: PIN, profileName: 'Again' });
  });
});

describe('Electron IPC bridge', () => {
  function fakeElectron() {
    const handlers = new Map<string, (...a: any[]) => any>();
    const ipcMain = { handle: (c: string, fn: any) => handlers.set(c, fn), removeHandler: (c: string) => handlers.delete(c) };
    const ipcRenderer = {
      invoke: (c: string, ...args: unknown[]) => handlers.get(c)!({ senderFrame: { url: 'app://sightline/index.html' } }, ...args),
      on: () => {}, removeListener: () => {},
    };
    return { handlers, ipcMain, ipcRenderer };
  }

  it('exposes only the renderer-safe surface and round-trips results and errors', async () => {
    const { vault, profileId } = await newVault();
    fillDemoProfile(vault, profileId);
    const sent: string[] = [];
    const { handlers, ipcMain, ipcRenderer } = fakeElectron();
    const off = registerVaultIpc(ipcMain, vault, () => [{ isDestroyed: () => false, webContents: { send: (c: string) => sent.push(c) } }],
      { allowedOrigins: ['app://sightline'] });
    assert.equal(handlers.size, RENDERER_METHODS.length);
    for (const forbidden of ['revealForFill', 'undoFill', 'markFillResult', 'startSession', 'log', 'describeProfileForAI'])
      assert.ok(!handlers.has(`sightline:vault:${forbidden}`), forbidden);

    const api = createVaultBridge(ipcRenderer);
    assert.equal((await api.status()).unlocked, true);
    assert.equal((await api.listFields(profileId)).length, 8);
    await assert.rejects(api.setField({ profileId, key: 'blocked.password', value: 'x', source: 'typed' }), { code: 'NEVER_STORE' });
    await api.lock();
    assert.deepEqual(sent, ['sightline:vault:locked']);
    await assert.rejects(api.listFields(profileId), { code: 'LOCKED' });

    // Untrusted origin is refused.
    const res = await handlers.get(vaultChannel('status'))!({ senderFrame: { url: 'https://evil.example/' } });
    assert.equal(res.ok, false);
    off();
    assert.equal(handlers.size, 0);
  });
});

void Clock;
