# Sightline overlay (frontend): integration notes

The React renderer in `frontend/`. It reaches the vault only through `window.sightline.vault.*`, and only imports types (`import type … from '@sightline/vault/contracts'`), so nothing from `database/` ends up in the bundle.

## Run it

```bash
cd frontend
npm install
npm run dev          # http://localhost:5173 (matches allowedOrigins in database/INTEGRATION.md)
npm test             # flows + axe accessibility checks
npm run typecheck    # needs ../database present (merge database-work, or check it out locally)
```

Outside Electron, `npm run dev` swaps in an in-memory **mock** of `window.sightline` (`src/dev/mockVault.ts`). It is development-only and is never included in `vite build`.

- `http://localhost:5173/?demo` starts with a seeded profile (Priya, PIN `246810`) and `skyway-demo.example` already approved.
- On the Fill screen, "Developer: simulate the flight passenger form" (or `sightlineDemoForm()` in the console) emits a detected-form event.

## Screens → vault methods

| Screen | File | Methods |
|---|---|---|
| Start | `App.tsx` | `status`, `getDefaultProfileId`, `getSettings`, `onLocked` |
| Setup | `screens/Setup.tsx` | `setup` → recovery code shown **once** and read aloud group by group → `getCatalog` → `setField(source: 'setup' \| 'voice')` |
| Unlock | `screens/Unlock.tsx` | `unlockWithPin`, `unlockWithDevice` (if enabled), `recoverWithCode`; `RATE_LIMITED` → countdown to `retryAt` |
| My details | `screens/Profile.tsx` | `listFields` (masked values shown as-is; screen readers hear "ending in 7 3"), `revealField` (shown for 30 s), `setField`, `deleteField`, `addCustomField` |
| Approved websites | `screens/Sites.tsx` | `listSites`, `approveSite`, `revokeSite`, `checkSite` |
| Fill preview / approval | `screens/Fill.tsx` | `previewFill` → **one** `recordApproval({kind:'fill_batch'})` for the selected standard keys; **one** `recordApproval({kind:'sensitive_field', fieldKeys:[key]})` per sensitive key, recorded when the user presses it and used immediately (60 s TTL); missing detail → `recordApproval({kind:'save_detail'})` + `setField(source:'form_prompt')` |
| Summary | `screens/Summary.tsx` | `sessionSummary` → `recordApproval({kind:'final_action'})`. The user presses Submit or Pay themselves. |
| Activity log | `screens/Activity.tsx` | `listActivity` (key or all, paged with `before`), `clearActivity` |
| Settings | `screens/Settings.tsx` | `getSettings`/`updateSettings` (applied live, saved after 0.5 s), `setAutoLockMinutes`, `setDeviceUnlock`, `changePin` |
| Backup and delete | `screens/Privacy.tsx` | `exportBackup` (saved as a .json download), `importBackup`, `wipe({confirm:'DELETE EVERYTHING'})` |

Errors: every call goes through `useVaultAction` (`hooks/app.tsx`). It shows `message` in a `role="alert"` box, speaks it unchanged, sends `LOCKED` to the unlock screen and `NOT_INITIALIZED` to setup.

Approval `method` is `'keyboard'` when the button was activated with Enter or Space, and `'tap'` otherwise. `'voice'` is reserved for when voice commands are wired up.

## ⚠️ Needs agreement with the backend: the form-session bridge

The vault contract covers neither how the renderer *gets* a `sessionId` nor how it hands approval ids back to main. The renderer expects an **optional** `window.sightline.session` (see `src/bridge/types.ts`), shaped after the backend's `FillOrchestrator` (`SessionStartOutcome` + `PlanOutcome`, `ApprovedFillInstruction`, `ExecutionReport`):

```ts
window.sightline.session = {
  onFormDetected(cb: (p: FormDetectedPayload) => void): () => void,   // main → renderer
  onSessionEnded?(cb: (i: { sessionId; reason }) => void): () => void, // main → renderer (optional)
  executeApprovedFills({ sessionId, instructions: ApprovedFillInstruction[] }): Promise<ExecutionReport>,
  undoFill({ sessionId, fillId }): Promise<{ restored: boolean; error?: string }>,
  stop(): Promise<void>,        // Stop button / Esc: halt any fill in progress
  rescan(): Promise<void>,      // look at the page again (e.g. right after approving the site)
  endSession({ sessionId, completed }): Promise<void>,
};
```

`FormDetectedPayload` = `{ sessionId | null, profileId, url, pageTitle, status: 'active'|'blocked', site: SiteCheck, fields: PageFieldMatch[], narration }`. `PageFieldMatch` is a trimmed `KeyMatch`: `{ pageFieldRef, pageLabel, fieldKey | null, sensitivity: 'standard'|'sensitive'|'blocked', hasValue, required, explanation }`.

**Proposed channel names** (placeholders, not used yet: the renderer only calls the methods above, so the names live entirely in the preload):

- `sightline:form:detected` (main → renderer, payload above)
- `sightline:form:ended` (main → renderer)
- `sightline:form:execute`, `sightline:form:undo`, `sightline:form:stop`, `sightline:form:rescan`, `sightline:form:end` (invoke)

If the backend prefers a different shape, only `src/bridge/types.ts` and the call sites in `Fill.tsx` and `Summary.tsx` change. Without the bridge, the overlay still runs: Fill shows "not connected to your browser" and everything else works.

## Accessibility

- Root font size is `16px × fontScale` (default 1.5). Every size is in rem, so the whole UI scales up to 400%.
- Three themes from `contrast`. The high-contrast themes are at 7:1 or higher. Focus rings are 4 px.
- Every screen moves focus to its `<h1>`. Landmarks: header, nav, main, and a "What Sightline is saying" region.
- Every spoken message is also shown in the caption bar. When narration is "only when I ask", or speech is unavailable, the caption bar becomes an `aria-live` region, so screen-reader users still hear it without double speech otherwise.
- Keys: **Esc** = Stop (speech and fills), **Alt+1…6** = sections, **Alt+L** = lock. Dialogs are native `<dialog>` (focus trapped, Esc cancels, focus returns).
- Voice entry uses the Web Speech API where available, with typing always possible.
- The tests run axe-core on setup, unlock, fill, summary and My details.

## Not stored by the renderer

Only appearance (`fontScale`, `contrast`) goes in localStorage, so the unlock screen opens at the user's size. Profile values, the recovery code and PINs are never persisted by the renderer, and revealed sensitive values are cleared after 30 s.
