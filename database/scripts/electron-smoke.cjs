/**
 * Smoke test inside Electron's own Node runtime. better-sqlite3 v13 is built on
 * N-API, so the binary npm installs must load in Electron without a rebuild.
 * Proves the vault loads and works the way the real app will run it.
 *
 *   npm run build
 *   npm install --no-save electron
 *   ELECTRON_RUN_AS_NODE=1 npx electron scripts/electron-smoke.cjs
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Vault } = require('../dist');

(async () => {
  assert.ok(process.versions.electron, 'Run this with Electron (ELECTRON_RUN_AS_NODE=1 npx electron ...)');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sightline-smoke-'));
  const file = path.join(dir, 'vault.db');
  const kdf = { N: 2 ** 12, r: 8, p: 1 };

  const v = Vault.open({ path: file, driver: 'better-sqlite3', kdf });
  assert.equal(v.driver, 'better-sqlite3', 'better-sqlite3 failed to load inside Electron');
  const { profileId } = await v.setup({ pin: '482915', profileName: 'Smoke' });
  v.setField({ profileId, key: 'identity.given_name', value: 'Priya', source: 'typed' });
  v.setField({ profileId, key: 'documents.passport_number', value: 'Z4829173', source: 'typed' });
  v.approveSite({ profileId, url: 'https://www.skybook.in' });
  const { session } = v.startSession({ profileId, url: 'https://www.skybook.in/pax' });
  const a = v.recordApproval({ sessionId: session.id, kind: 'sensitive_field', fieldKeys: ['documents.passport_number'], decision: 'approved', method: 'tap' });
  const { value } = v.revealForFill({ sessionId: session.id, approvalId: a.id, fieldKey: 'documents.passport_number', pageFieldRef: '#pp' });
  assert.equal(value, 'Z4829173');
  v.close();

  const v2 = Vault.open({ path: file, driver: 'better-sqlite3', kdf });
  await v2.unlockWithPin('482915');
  assert.equal(v2.listFields(profileId).length, 2);
  v2.close();

  const raw = fs.readFileSync(file).toString('latin1');
  assert.ok(!raw.includes('Priya') && !raw.includes('skybook'), 'plaintext found in DB file');
  console.log(`Electron ${process.versions.electron} (Node ${process.versions.node}) on ${process.platform}: vault OK with better-sqlite3`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
