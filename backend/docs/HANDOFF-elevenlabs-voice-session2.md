# Handoff 2: ElevenLabs voice for Sightline (setup done, build next)

This continues `HANDOFF-elevenlabs-voice.md` (the original brief, section numbers below refer to it). Read that file first: it defines the hybrid-voice privacy rule and tasks A–H. This file records what was verified on the user's machine, what changed in the plan, and what to do next.

Date of setup: 1 Dec 2026.

---

## 1. State right now

**Done and verified on the user's machine**
- Repo: `github.com/TabithaStephen/Sightline-AI-Whackiest`, branch **`backend-work`**, checked out and up to date.
- Working folder (Windows, Git Bash in VS Code): `~/Sightline/Sightline-AI-Whackiest/backend`.
  - The Explorer also shows several deeper, nested copies of the repo (`Sightline-AI-Whackiest/Sightline-AI-Whackiest/...`). They are accidental duplicates. **Ignore them.** Only use the top-level `backend` folder.
- `npm install` done (160 packages). It reports 4 vulnerabilities (1 moderate, 1 high, 2 critical). **Do not run `npm audit fix --force`.** Review them separately later. The `esbuild` install-script warning is harmless; if tests complain about esbuild, run `npm install-scripts approve esbuild`.
- `backend/.env` exists (copied from `.env.example`) and is git-ignored (`.env` is in `backend/.gitignore`).
- ElevenLabs account: **Creator plan**. API key works. Verified by direct `curl` calls:
  - `GET /v1/voices` returns the voice list (needs `voices_read` permission, now granted).
  - `POST /v1/text-to-speech/{voice_id}/stream?output_format=mp3_44100_128` with model `eleven_flash_v2_5` returns playable audio (~100 KB for a three-sentence clip). The user heard it play.
- **Chosen voice: Alice** ("Clear, Engaging Educator", premade), voice id `Xb7hH8MSUJpSbSDYk0k2`. The voice id is not a secret. Other candidates tested/listed: Daniel `onwK4e9ZLuTAKqWW03F9`, Matilda `XrExE9yKIg1WjnnlVkGX`.

**`backend/.env` should contain (key redacted, never write it anywhere else):**
```
ELEVENLABS_API_KEY=<set locally, never commit, never paste into chats>
ELEVENLABS_VOICE_ID=Xb7hH8MSUJpSbSDYk0k2
```
The other voice settings from §4A of the original brief (model, STT model, output format, mode, timeout) are **not in `.env` yet**. `config.ts` should supply defaults so the app works without them.

**Not done / not verified**
- No code written yet on `backend-work` for voice. Tasks A–H are all open.
- Not yet tested against ElevenLabs: realtime STT (`scribe_v3_live`), and the single-use token call (`tokens.singleUse.create('realtime_scribe')`). The current API key was created with at least Voices: Read and Text to Speech. **Speech to Text and the token permission are unconfirmed.** If the token call returns a permission error, widen the key in the dashboard (Developers → API Keys).
- Hindi/Kannada support for the chosen TTS model and Scribe: not checked (original §6 question 1). Check `GET /v1/models` before promising either.

---

## 2. Security housekeeping (important)

- An earlier API key was shown in a screenshot in the previous session. The user was told to delete it and create a new one. **Confirm the old key is revoked** in the dashboard before going further.
- Never ask the user to paste the key into chat. Never print it. Use `echo $ELEVENLABS_VOICE_ID` (fine) but never `echo $ELEVENLABS_API_KEY`.
- When the user shares screenshots, remind them to close the `.env` tab first.
- Before every commit: `git status` and confirm `.env`, `*.mp3`, `body.json` and any test clips are not staged. A stray `voice-test.mp3` may still sit in `backend/`; delete it (`rm voice-test.mp3`).

---

## 3. What the code looks like today (read from `backend-work`)

- `backend/package.json`: Node ≥ 20, ESM (`"type": "module"`, imports end in `.js`), Express 5, zod 3, dotenv, vitest + supertest. Scripts: `dev`, `start`, `build`, `typecheck`, `test`.
- `src/config.ts`: reads env, resolves `aiMode` (`live`/`mock`), exports `config` with an `ai` block. **Copy this pattern for a `voice` block** (`cloud` when key + voice id present and mode isn't `local`; otherwise `local`). It has an `int()` helper for numeric env vars.
- `src/app.ts`: `createApp()` builds the app, mounts routers with `app.use('/api', xRouter)`. Add `voiceRouter` here, before the 404 handler.
- `src/routes/health.ts`: returns `{ ok, data: { ..., aiMode, aiModel, ... } }`. Add the `voice` object here (never include the key).
- `src/middleware/logging.ts`: logs method, path, status, duration only. Bodies are never logged. Good, but add a test that proves it.
- `src/middleware/errors.ts`: `ApiError(status, code, message, details?)` with a fixed `ErrorCode` union. **Add the new codes** (`personal_data_suspected`, `voice_local`, `voice_unavailable`, and any rate-limit code). The central handler returns `{ ok: false, error: { code, message, details } }`. The brief wants `useLocalVoice: true` in the response body, so either put it in `details` and also at the top level, or return these voice errors directly from the voice router. Agree one shape and document it.
- `src/services/narration.ts`: spoken wording helpers. "The frontend owns text-to-speech; the backend only supplies the words."
- `src/vault/contracts-mirror.ts`: mirror of the database package contracts. `MainVaultApi` currently has `getCatalog`, `log`, etc. but **no `listFields`**. It must be added (task E). The real `Vault` class has it.
- `src/vault/fakeVault.ts` implements `MainVaultApi` for tests; add `listFields` there too.
- `src/vault/orchestrator.ts`: produces `narration` strings and calls `vault.log()` through `safeLog`. All of these spoken lines must go through `decideVoice`.
- Tests: `backend/tests/api.test.ts`, `secure-flow.test.ts` (vitest + supertest).

---

## 4. Plan changes and gaps found since the original brief

1. **The backend guard cannot detect names.** The backend never sees profile values, so its guard (task B) is pattern-only: emails, 4+ digits, passport-shaped tokens, dates. "Filling first name: Priya." passes it. The real privacy decision is `decideVoice` in Electron main (task E). Test and review that piece hardest.
2. **`listFields` only helps with standard values.** Sensitive values come back masked, so `decideVoice` cannot match a spoken passport number against the profile; only the regex guard catches it. Ask the database owner for `vault.containsPersonalData(profileId, text): boolean`.
3. **Scribe streams everything the user says.** A command like "Change my phone number to 98450…" would send the value to the cloud. Use push-to-talk, or close Scribe whenever the UI is waiting for a value. Put this in the frontend contract (task F).
4. **Matching should lean local.** Short profile values ("Yes", "A", "Pune") will make some sentences route local. That is the safe direction. Use whole-word, case-insensitive matching with no minimum length. Also compare with spaces and dashes stripped for phone numbers.
5. **Protect the token endpoint.** Rate-limit it (about 10 per minute per client), and bind the server to `127.0.0.1` for the demo so nothing else on the network can spend credits.
6. **The key must not ship inside the app.** If the backend is bundled with Electron, the key ships with it. Fine for the hackathon; flag it for launch (needs a hosted proxy).
7. Zero retention (`enable_logging=false`) is still enterprise-only, even on Creator. Do not send it. The hybrid rule still applies. Creator does allow voice-library voices via API and commercial use.

---

## 5. Build order

1. **Config + health + error codes** (task A, D). Defaults so everything works with no key. Add `ELEVENLABS_*` and `SIGHTLINE_VOICE_*` entries to `.env.example` with the key **empty**.
2. **Privacy guard** as a pure function (`src/voice/guard.ts`) with the exact cases from task G: emails, `9845012345`, `+91 98450 12345`, `Z4829173`, `14/03/1998`, `1998-03-14` → blocked; "I can fill 6 of 8 fields" and "••••••73" → allowed.
3. **`POST /api/voice/speak`** (task B): zod body, guard → 422, local mode → 409, otherwise `fetch` to ElevenLabs with `AbortController` timeout, pipe the body to the client as `audio/mpeg` (use `Readable.fromWeb` on the response body). Timeout / non-200 / network error → 503 `voice_unavailable`. Never log text. Optional LRU cache (~200 entries) keyed by sha256 of text|voiceId|model|lang, only for text that passed the guard.
4. **`POST /api/voice/stt-token`** (task C): `@elevenlabs/elevenlabs-js` (`npm i @elevenlabs/elevenlabs-js`), `elevenlabs.tokens.singleUse.create('realtime_scribe')`, 409 in local mode, rate limit.
5. **`decideVoice`** (task E): `src/voice/decideVoice.ts` pure function + `listFields` added to `MainVaultApi` and `FakeVault` + IPC route `sightline:voice:route` → `{ route, text }`. Apply to every spoken line (narration strings, `vault.log()` messages, vault-generated messages).
6. **Tests** (task G): mock `fetch` and the SDK; never call the real API in tests. Include a logger spy proving request text never appears in logs.
7. **Docs** (task F + README): frontend playback contract, endpoint list, env vars, the hybrid rule, and the points in §4 above.

Everything in steps 1–6 runs without a key (local mode), so tests need no secrets.

---

## 6. Using the real ElevenLabs API (for manual checks)

Request that works (from Git Bash, with `.env` loaded via `set -a; source .env; set +a`):
```bash
curl -s -X POST "https://api.elevenlabs.io/v1/text-to-speech/$ELEVENLABS_VOICE_ID/stream?output_format=mp3_44100_128" \
  -H "xi-api-key: $ELEVENLABS_API_KEY" -H "Content-Type: application/json" \
  -d '{"text":"Hello, I am Sightline.","model_id":"eleven_flash_v2_5","language_code":"en"}' \
  --output voice-test.mp3
```
- If the output file is tiny, `cat` it: it holds a JSON error. `{"detail":"Not Found"}` meant the voice id was empty in the URL (variable not loaded).
- `missing_permissions` → key lacks a permission (Voices: Read, Text to Speech, Speech to Text).
- Play clips by clicking the `.mp3` in the VS Code Explorer (built-in player) or by dragging into a Chrome tab. `start file.mp3` did not work on this machine.

---

## 7. Machine and workflow notes

- OS: Windows. Terminal: Git Bash inside VS Code. Commands in the original brief assume bash, which is fine here. In PowerShell, use `curl.exe`, not `curl`.
- Use Ctrl+Shift+V to paste in the terminal; pasting long text sometimes injects `[200~` junk. If the terminal stops accepting input, click inside it, press Ctrl+` or open a new one.
- To get a terminal in the right folder: right-click the top-level `backend` folder in the Explorer → Open in Integrated Terminal. The prompt should end `backend (backend-work)`.
- Create a feature branch off `backend-work` for the voice work (for example `backend-voice`) instead of committing straight onto `backend-work`.
- Do not edit `database/`. Ask the database owner for `containsPersonalData` and the optional `cloudDictation` setting (original §6 questions 3–4).

---

## 8. Done-when checklist (from original §H, unchanged)

- [ ] With **no** ElevenLabs key, everything works with the built-in voice and tests pass.
- [ ] With a key, plain narration plays in Alice's voice; any line with a profile value plays in the built-in voice.
- [ ] No profile value is ever sent to ElevenLabs, proven by `decideVoice` + guard tests.
- [ ] The key appears only in `backend/.env`: not in the renderer, git, any response or log.
- [ ] "Stop" silences both voices instantly (frontend; contract written).
- [ ] `backend/README.md` documents endpoints, env vars and the hybrid rule.

## 9. Open questions still for the team

1. Languages: confirm Hindi and Kannada support for `eleven_flash_v2_5` and `scribe_v3_live` via `GET /v1/models` before promising them.
2. Is the backend bundled with Electron for the demo (key exposure) or run separately? Decide before launch.
3. `cloudDictation` setting and `vault.containsPersonalData`: waiting on the database owner.
