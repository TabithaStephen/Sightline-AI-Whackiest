# Integrating the Sightline database

Who uses what:

| Team / branch | Talks to the vault via | Can see plaintext values? |
|---|---|---|
| **Backend** (`backend-work`): Electron main process, AI layer, browser bridge | Direct `Vault` instance (`import { Vault } from '@sightline/vault'`) | Yes, but only through `revealForFill()`, which is approval-gated |
| **Frontend** (`frontend-work`): React overlay renderer | `window.sightline.vault.*` over IPC | Standard values for display and preview; sensitive values only through an explicit `revealField()` |
| **AI service** (LLM API) | Backend passes it `describeProfileForAI()` output | **Never** |
| **Browser extension** | Backend over native messaging or WebSocket | Receives one value per approved fill |

All types live in `src/contracts.ts`. Import them from both sides so the shapes cannot drift:

```ts
import type { DisplayField, FillPreviewItem, VaultErrorShape } from '@sightline/vault/contracts';
```

---

## 1. Backend (Electron main)

### Add the package

Monorepo layout (suggested once branches merge):

```
/database   ← this package
/backend    ← "dependencies": { "@sightline/vault": "file:../database" }
/frontend
```

Then `cd database && npm run build` before running the app, or point TS paths at `database/src`.

**Native module:** the vault uses `better-sqlite3` **v13**, which is N-API based. Don't add `electron-rebuild` / `@electron/rebuild` for it, and don't pin it to v12: v12 doesn't build against current Electron. If you use a bundler (Vite/webpack) for the main process, mark `better-sqlite3` as **external**.

### Wire it up (main.ts)

```ts
import { app, BrowserWindow, ipcMain, powerMonitor, safeStorage, systemPreferences } from 'electron';
import path from 'node:path';
import { Vault, registerVaultIpc, electronSafeStorageProtector, touchIdGate, bindAutoLockToSystem } from '@sightline/vault';

app.whenReady().then(() => {
  const vault = Vault.open({
    path: path.join(app.getPath('userData'), 'sightline-vault.db'),
    deviceProtector: electronSafeStorageProtector(safeStorage),  // binds PIN to this device
    deviceUnlockGate: touchIdGate(systemPreferences),            // macOS Touch ID before device unlock
  });
  registerVaultIpc(ipcMain, vault, () => BrowserWindow.getAllWindows(), {
    allowedOrigins: [app.isPackaged ? 'app://sightline' : 'http://localhost:5173'],
  });
  bindAutoLockToSystem(powerMonitor, vault);   // lock on sleep / screen lock / shutdown
  app.on('before-quit', () => vault.close());
  // vault.pruneActivity(30) after the first unlock, if you want log retention
});
```

`electronSafeStorageProtector` returns `null` when the OS keychain is missing or fake (Linux `basic_text`). The vault still works, and `status().warnings` tells the user. Call it after `app.whenReady()`.

**Verify on your machine** (inside real Electron):

```bash
cd database && npm run build
npm install --no-save electron
ELECTRON_RUN_AS_NODE=1 npx electron scripts/electron-smoke.cjs
```

`preload.ts`:

```ts
import { contextBridge, ipcRenderer } from 'electron';
import { exposeVault } from '@sightline/vault/preload';
exposeVault(contextBridge, ipcRenderer);
```

### The fill flow (main process only)

```mermaid
sequenceDiagram
  participant Ext as Browser extension
  participant Main as Backend (main)
  participant V as Vault
  participant UI as Overlay (renderer)
  participant AI as LLM API
  Ext->>Main: form detected (url, fields[])
  Main->>V: startSession({profileId, url, pageTitle})
  alt site not approved / look-alike
    V-->>Main: session.status = 'blocked', site.explanation
    Main->>UI: speak(site.explanation)
  else approved
    Main->>V: describeProfileForAI(profileId)
    Main->>AI: page fields + catalog (no values)
    AI-->>Main: pageField → fieldKey matches
    Main->>UI: show preview
    UI->>V: previewFill({sessionId, fieldKeys})
    UI->>V: recordApproval(fill_batch, standard keys)
    UI->>V: recordApproval(sensitive_field, ['documents.passport_number'])
    UI-->>Main: approvalIds
    loop each approved field
      Main->>V: revealForFill({sessionId, approvalId, fieldKey, pageFieldRef, previousValue})
      V-->>Main: {fillId, value}
      Main->>Ext: fill(pageFieldRef, value)
      Ext-->>Main: read-back ok / error
      Main->>V: markFillResult({fillId, accepted, error})
    end
    UI->>V: sessionSummary(sessionId)
    UI->>V: recordApproval(final_action)  (the user clicks Pay or Submit themselves)
  end
```

Code sketch:

```ts
// 1. Extension reports a form
const { session, site } = vault.startSession({ profileId, url, pageTitle });
if (session.status === 'blocked') return narrate(site.explanation);   // look-alike / unknown / insecure

// 2. Deterministic matching first, LLM for the rest (values never leave the vault)
const catalog = vault.describeProfileForAI(profileId);
const matches = pageFields.map((f) => ({
  pageFieldRef: f.ref,
  fieldKey: vault.findByAutocomplete(f.autocomplete ?? '')?.key ?? ruleMatch(f, catalog) ?? null,
}));
// unresolved → send {labels, placeholders, types} + catalog to the LLM

// 3. Blocked fields (password, card, OTP): tell the user to enter them; never fill
//    catalog entries with neverStore: true / category 'blocked'

// 4. After the user approves in the UI (renderer calls recordApproval and sends the approvalId to main):
const { fillId, value } = vault.revealForFill({
  sessionId: session.id, approvalId, fieldKey: 'identity.given_name',
  pageFieldRef: '#firstName', pageLabel: 'First Name*', previousValue: currentPageValue,
});
const ok = await extension.fill('#firstName', value);   // fire input/change/blur, then read back
vault.markFillResult({ fillId, accepted: ok.accepted, error: ok.error });

// Undo: const { pageFieldRef, previousValue } = vault.undoFill(fillId); extension.fill(pageFieldRef, previousValue)
// Done: vault.endSession({ sessionId: session.id, status: 'completed' })
```

**Rules the vault enforces, so your code will get a `VaultError` if it tries otherwise:**

- `fill_batch` approvals may only contain **standard** fields. Each sensitive field needs its own `sensitive_field` approval, which is **single use** and expires in **60 s**. Batches expire in 5 min.
- A page navigation to a different origin needs a **new session**, and approvals do not carry over.
- Revoking a site stops `revealForFill` immediately, even mid-session.
- Blocked keys throw `NEVER_STORE` everywhere.

### Who logs what (activity log and narration replay)

The vault **already logs** these stages, with ready-to-speak messages: `approval`, `final_action`, `fill`, `verify`, `undo`, `blocked`, `vault`.
The backend should log the rest with `vault.log({ sessionId, stage, importance, message })`: `detect` ("This page has eight fields"), `read`, `match` ("Matched date of birth to your profile"), `missing`, `explain`, `compare`, `stop`, `error`.
Use `importance: 'key'` for anything spoken in "key decisions only" narration mode. Sensitive values that slip into a message are masked automatically.

### Missing-detail flow

```ts
// Field has a catalog key but no value → ask the user, then (after they agree to save):
vault.setField({ profileId, key: 'travel.meal_preference', value: 'Vegetarian', source: 'form_prompt' });
// Field with no catalog key at all:
const entry = vault.addCustomField({ label: 'Wheelchair model', category: 'travel' });
vault.setField({ profileId, key: entry.key, value: 'Folding, 14 kg', source: 'form_prompt' });
```

---

## 2. Frontend (React overlay)

Everything is on `window.sightline.vault`. Each method returns a Promise and **rejects with `{ code, message, retryAt? }`**. The `message` strings are written to be spoken as they are.

```ts
import type { VaultErrorShape } from '@sightline/vault/contracts';
const vault = window.sightline.vault;

try {
  await vault.unlockWithPin(pin);
} catch (e) {
  const err = e as VaultErrorShape;
  speak(err.message);              // "That PIN didn't work. 3 attempts left before a short wait."
  if (err.code === 'RATE_LIMITED') startCountdown(err.retryAt!);
}

useEffect(() => vault.onLocked(() => navigate('/unlock')), []);
```

### PIN re-check (new in v0.2)

Showing a **sensitive** detail (`revealField`), `exportBackup` and `setDeviceUnlock(true)` need the PIN within the last 60 seconds. Otherwise they reject with `REAUTH_REQUIRED`. Handle it once, generically:

```ts
async function withPin<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (e: any) {
    if (e.code !== 'REAUTH_REQUIRED') throw e;
    speak(e.message);                        // "Please enter your PIN again to show your passport number."
    const pin = await askForPin();           // your PIN dialog
    await vault.reauthenticate(pin);         // or vault.reauthenticateWithDevice() for Touch ID
    return action();
  }
}
const passport = await withPin(() => vault.revealField({ profileId, key: 'documents.passport_number' }));
```

`status().recentlyVerified` tells you whether the window is open. Unlocking with the PIN opens it too.

### Security warnings

Show and speak each line of `status().warnings` on the home and settings screens, for example when the device has no secure keychain.

### Screen → method map

| Screen (concept §12) | Methods |
|---|---|
| App start | `status()` → `initialized ? (unlocked ? home : unlock) : setup` |
| Setup (Scene 2) | `setup({pin, profileName})` → **show and read aloud `recoveryCode` once** → `getCatalog()` to build the form → `setField({..., source: 'voice' \| 'typed'})` |
| Unlock | `unlockWithPin`, `unlockWithDevice` (if `status().deviceUnlockEnabled`), `recoverWithCode` |
| PIN re-check | `reauthenticate(pin)`, `reauthenticateWithDevice()` (see below) |
| Profile (view/edit/delete) | `listFields(profileId)` (sensitive are pre-masked, `masked: true`), `revealField`, `setField`, `deleteField` |
| Approved sites | `listSites`, `approveSite`, `revokeSite`, `checkSite` |
| Fill preview / approval (Scene 5) | `previewFill({sessionId, fieldKeys})` → "I can fill 6 of 8…" → `recordApproval({kind:'fill_batch', …})`, then one `recordApproval({kind:'sensitive_field', fieldKeys:[key]})` per sensitive field |
| Summary (Scene 6) | `sessionSummary(sessionId)` → `recordApproval({kind:'final_action'})` |
| Activity / replay | `listActivity({profileId, importance?: 'key', limit})` (newest first) |
| Settings | `getSettings`, `updateSettings({profileId, patch})`, `setAutoLockMinutes`, `setDeviceUnlock`, `changePin` |
| Privacy | `exportBackup(passphrase)` (returns a JSON string to save as a file), `importBackup`, `wipe({confirm:'DELETE EVERYTHING'})` |

`sessionId` reaches the renderer from main through the backend's own IPC event, for example `form-detected`. Settle that event name with the backend team.

### Value formats the UI should expect

- Dates are stored as `YYYY-MM-DD`. Input accepts `DD/MM/YYYY`, `DD-MM-YYYY` or ISO; read dates back in a natural spoken form.
- Phone numbers are stored as digits with an optional leading `+`.
- Enum fields (`format: 'enum'`) list choices in `enumValues`. Free text is allowed too.
- Sensitive values come pre-masked as `••••••73`. Read them as "ending in 7 3".

---

## 3. Error codes

| Code | Typical cause | Suggested UX |
|---|---|---|
| `NOT_INITIALIZED` | First run | Go to setup |
| `LOCKED` | Auto-lock fired | Go to unlock; retry after |
| `BAD_CREDENTIALS` / `RATE_LIMITED` | Wrong PIN / too many | Speak message; countdown to `retryAt` |
| `DEVICE_UNLOCK_UNAVAILABLE` | No keychain, or device unlock off | Fall back to PIN |
| `NEVER_STORE` | Password, card, OTP or Aadhaar | "You'll enter this one yourself" |
| `INVALID_INPUT` | Validation (date, email, PIN strength…) | Speak message, re-ask |
| `SITE_NOT_APPROVED` | Unknown or look-alike site, or revoked | Speak `checkSite().explanation`, offer approval if `unknown` |
| `APPROVAL_REQUIRED` / `APPROVAL_EXPIRED` / `APPROVAL_USED` / `APPROVAL_DENIED` | Approval gate | Ask the user again |
| `SESSION_CLOSED` | Page changed | Start a new session |
| `BACKUP_INVALID` | Wrong passphrase / bad file | Speak message |
| `REAUTH_REQUIRED` | Sensitive reveal / export / device unlock without a recent PIN | Ask for the PIN, `reauthenticate(pin)`, retry |

## 4. Branch workflow

- This package lives in `database/` on `database-work`. It doesn't touch any other folder or the root README, so merging into `main` should not conflict.
- Schema changes: add a new entry to `MIGRATIONS` in `src/migrations.ts`, run `npm run schema:dump`, and run `npm test`.
- Contract changes (`src/contracts.ts`) affect both other teams. Call them out in the PR.
