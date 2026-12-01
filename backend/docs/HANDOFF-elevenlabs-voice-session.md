# Handoff: ElevenLabs voice for Sightline (backend)

You are taking over the **voice integration** for Sightline, an AI overlay that helps people with visual impairments fill in web forms. The overlay speaks every step aloud and takes voice commands. Your job is to make that voice use **ElevenLabs** without breaking Sightline's core privacy promise.

Read this whole file before writing code.

---

## 1. Repo and where things are

- Repo: `github.com/TabithaStephen/Sightline-AI-Whackiest`. Work on the **`backend-work`** branch.
- Concept document: `docs/Sightline_Concept_Document_v3.docx` (on `database-work`). Sections 6 ("Voice narration of every action") and 11 ("Voice") define the voice behaviour.
- **Backend** (`backend/`, branch `backend-work`): Node ≥ 20, TypeScript, **ESM** (`"type": "module"`, imports end in `.js`), **Express 5**, **zod** validation, **vitest + supertest** tests. Key files:
  - `src/config.ts` reads env and resolves `aiMode` (`live` / `mock`). Copy this pattern for voice.
  - `src/app.ts` builds the Express app and mounts routers under `/api`. Add the voice router here.
  - `src/routes/health.ts` should report voice mode.
  - `src/services/narration.ts` holds the spoken wording ("the frontend owns text-to-speech; the backend only supplies the words").
  - `src/vault/orchestrator.ts` is the Electron-main fill flow. It produces `narration` strings and calls `vault.log()`.
  - `src/middleware/errors.ts` has `ApiError(status, code, message)`.
- **Database / Profile Vault** (`database/`, branch `database-work`, package `@sightline/vault`): encrypted on-device SQLite running in the Electron **main** process. Read `database/INTEGRATION.md` and `database/src/contracts.ts`. Relevant bits:
  - `AccessibilitySettings` already has `voiceRate`, `voiceName`, `narrationLevel` (`full` / `key` / `on_request`), `responseLength` and `language` (default `en-IN`).
  - The vault itself logs messages such as `"Filling first name: Priya."`. These **contain personal values**.
  - `vault.listFields(profileId)` returns standard values in plain text and sensitive values masked (`••••••73`).

---

## 2. The rule you must not break: hybrid voice

The concept doc promises that **personal details never leave the device**. ElevenLabs is a cloud service and keeps request text by default. Its zero-retention option (`enable_logging=false`) is **enterprise-only**, so it is not available to us.

The team chose **hybrid voice**:

| Spoken line | Voice | Example |
|---|---|---|
| Contains **no** profile value | **ElevenLabs** (cloud) | "This page has eight fields. I can fill six of them from your profile." |
| Contains **any** profile value (name, phone, email, date of birth, address, passport, ID…) | **Built-in OS voice** (on device, Web Speech API `speechSynthesis` in the renderer) | "Filling first name: Priya." |
| ElevenLabs unavailable (no key, error, timeout, offline) | Built-in OS voice | anything |

**When in doubt, use the local voice.** A wrong "local" costs a slightly different voice. A wrong "cloud" leaks someone's data.

Speech-to-text follows the same principle:

- **Voice commands** ("Fill this form", "What is this field asking for?", "Stop", "Compare these options") may use ElevenLabs Scribe.
- **Dictating a profile value** (setup, or answering "What's your meal preference?") defaults to **typed entry**. Cloud dictation for **standard** fields is allowed only if the user switched on a "Use cloud dictation" setting, which is off by default.
- **Sensitive fields** (passport, government ID) are **never** dictated to the cloud. This matches concept doc §16: "offer typed entry for IDs".

---

## 3. Architecture

```
Renderer (React overlay, frontend team)
  ├─ speak(text)  ──IPC──► Electron main: decideVoice(text, profileId)
  │                              │  'local'  → renderer uses speechSynthesis
  │                              │  'cloud'  → renderer plays GET/POST /api/voice/speak audio
  ├─ <audio> / speechSynthesis playback, "Stop" cancels both
  └─ mic (commands) → @elevenlabs/react useScribe(token) ◄── /api/voice/stt-token

Backend (Express, this branch)
  ├─ POST /api/voice/speak      → ElevenLabs TTS stream (API key stays here)
  ├─ POST /api/voice/stt-token  → ElevenLabs single-use token for realtime Scribe
  └─ GET  /api/health           → voice: { mode, model, voiceId }

Electron main (orchestrator + vault)
  └─ decideVoice(): checks text against the user's profile values + PII patterns
```

**The ElevenLabs API key must never reach the renderer or be bundled in the app.** It lives only in `backend/.env`.

---

## 4. Tasks

### A. Config (`src/config.ts`, `.env.example`)

Add a `voice` block alongside `ai`:

```
# --- Voice (ElevenLabs). Optional: with no key, voice runs in LOCAL mode and
# the overlay uses the computer's built-in voice for everything.
ELEVENLABS_API_KEY=
ELEVENLABS_VOICE_ID=            # a premade voice id; voice-library voices need a paid plan via API
ELEVENLABS_TTS_MODEL=eleven_flash_v2_5
ELEVENLABS_STT_MODEL=scribe_v3_live
ELEVENLABS_OUTPUT_FORMAT=mp3_44100_128
SIGHTLINE_VOICE_MODE=auto       # auto | local  (local = never call ElevenLabs, e.g. offline demos)
SIGHTLINE_VOICE_TIMEOUT_MS=4000
```

`voice.mode` is `'cloud'` when a key and voice id are present and the mode isn't forced to `local`. Otherwise it is `'local'`. As with `aiMode`, availability is never assumed: any per-request failure degrades to local.

### B. `POST /api/voice/speak`

- Body (zod): `{ text: string (1–1000 chars), languageCode?: string (ISO 639-1), voiceId?: string }`.
- **Server-side privacy guard** (defence in depth; the main decision is in task E). Reject with **422** `{ code: 'personal_data_suspected', useLocalVoice: true }` if the text matches any of:
  - an email address;
  - 4 or more consecutive digits, ignoring spaces and dashes (phones, PINs, IDs, dates, postal codes);
  - a passport- or ID-shaped token: a letter followed by 6 or more digits, or 2+ letters mixed with 4+ digits;
  - a date such as `14/03/1998` or `1998-03-14`.
  Masked values like `••••••73` are fine (two digits).
- In `local` mode, respond **409** `{ code: 'voice_local', useLocalVoice: true }` without calling ElevenLabs.
- Otherwise stream from ElevenLabs:
  ```
  POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}/stream?output_format={ELEVENLABS_OUTPUT_FORMAT}
  Header: xi-api-key: {ELEVENLABS_API_KEY}
  Body:   { "text": "...", "model_id": "eleven_flash_v2_5", "language_code": "en" }
  ```
  Pipe the response body to the client with `Content-Type: audio/mpeg`. Use `fetch` with an `AbortController` timeout (`SIGHTLINE_VOICE_TIMEOUT_MS`). On timeout, non-200 or network error, return **503** `{ code: 'voice_unavailable', useLocalVoice: true }`.
- **Never log the text** (it's user-facing narration). Log only length, status and duration. Check `middleware/logging.ts` doesn't log bodies.
- Optional but cheap: an in-memory LRU cache (around 200 entries) keyed by `sha256(text|voiceId|model|lang)` for repeated fixed phrases ("Would you like me to go ahead?"). Only cache text that passed the guard.
- Do **not** send `enable_logging=false`. It's enterprise-only and the request will fail on our plan.

### C. `POST /api/voice/stt-token`

- Returns a **single-use token** for realtime Scribe so the renderer can stream the mic directly to ElevenLabs without seeing the API key. Tokens expire after 15 minutes.
- Use the official SDK on the server (add the dependency `@elevenlabs/elevenlabs-js`):
  ```ts
  import { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
  const elevenlabs = new ElevenLabsClient({ apiKey: config.voice.apiKey });
  const token = await elevenlabs.tokens.singleUse.create('realtime_scribe');
  res.json({ ok: true, data: { token, modelId: config.voice.sttModel } });
  ```
- In `local` mode, return 409 `{ useLocalVoice: true }`. The frontend then falls back to keyboard input.
- Rate-limit it (for example, 10 per minute per client) so a bug can't burn credits.

### D. Health

Add `voice: { mode, ttsModel, sttModel, voiceConfigured: boolean }` to `GET /api/health`. Never include the key.

### E. Electron-main voice router: `decideVoice(text, profileId)`

This is the real privacy decision, and it must run where the vault is (Electron main), because only there can it compare text against the user's actual values.

```ts
// src/voice/decideVoice.ts
export type VoiceRoute = 'cloud' | 'local';
export function decideVoice(text: string, profileValues: string[], cloudAvailable: boolean): VoiceRoute
```

- Return `'local'` if `cloudAvailable` is false, if the text contains any profile value (case-insensitive; also compare with spaces and dashes removed for phone numbers), or if it matches the same PII patterns as task B.
- **Getting `profileValues`**: ask the database owner to add a vault method `vault.containsPersonalData(profileId, text): boolean`, which keeps values inside the vault. Until it exists, use `vault.listFields(profileId).filter(f => !f.masked).map(f => f.display)`. You'll need to add `listFields` to `MainVaultApi` in `src/vault/contracts-mirror.ts`; it exists on the real `Vault` class.
- Apply it to **every** spoken line: orchestrator `narration` strings, messages passed to `vault.log()`, and vault-generated activity messages (`"Filling first name: Priya."` must route **local**).
- Expose it to the renderer over IPC as a single call such as `sightline:voice:route` → `{ route, text }`. The renderer never needs profile values to do this.

### F. Contract for the frontend team (write it down; they implement playback)

- `speak(text)`: ask main for the route. If `local`, use `speechSynthesis.speak(new SpeechSynthesisUtterance(text))` with `rate = settings.voiceRate` and `lang = settings.language`. If `cloud`, `POST /api/voice/speak` and play the audio. If that returns `useLocalVoice: true` or fails, speak locally instead. **Never show a voice error to the user.**
- Lines are queued in order and one voice never talks over the other. **"Stop"** (voice command or key) cancels the queue, pauses the `<audio>`, and calls `speechSynthesis.cancel()` immediately. This is a concept doc must-have.
- Respect `narrationLevel`: `full` speaks everything, `key` speaks only entries with `importance: 'key'`, and `on_request` speaks nothing unless asked. Everything spoken also appears as large text (frontend).
- Mic for **commands**: `useScribe` from `@elevenlabs/react` with `modelId: 'scribe_v3_live'` and a token from `/api/voice/stt-token`, using `onCommittedTranscript` to dispatch commands. When the UI is asking for a **profile value**, don't open Scribe; show a text box, unless cloud dictation is enabled **and** the field is standard.

### G. Tests (vitest + supertest; mock `fetch` and the SDK, and never call the real API in tests)

- No key → `/api/voice/speak` returns 409 `useLocalVoice`, and health shows `mode: 'local'`.
- Guard: emails, `9845012345`, `+91 98450 12345`, `Z4829173`, `14/03/1998` and `1998-03-14` → 422. `"I can fill 6 of 8 fields"` and `"••••••73"` → allowed.
- Cloud path: correct URL, `xi-api-key` header, `model_id`, and audio streamed with `audio/mpeg`.
- ElevenLabs 500 or timeout → 503 `useLocalVoice`.
- The request text never appears in logs: spy on the logger.
- `decideVoice`: returns `local` for a line containing a profile value, for PII patterns, and when cloud is unavailable; `cloud` otherwise.
- The token endpoint returns the token, and returns 409 in local mode.

### H. Done when

- [ ] With **no** ElevenLabs key, everything still works with the built-in voice, and tests pass.
- [ ] With a key, plain narration plays in the ElevenLabs voice, and any line with a profile value plays in the built-in voice.
- [ ] No profile value is ever sent to ElevenLabs: proven by `decideVoice` + guard tests.
- [ ] The API key appears only in `backend/.env`: not in the renderer, not in git, not in any response or log.
- [ ] "Stop" silences both voices instantly (frontend; contract written in F).
- [ ] `backend/README.md` documents the endpoints, env vars and the hybrid rule.

---

## 5. Don'ts

- Don't send profile values, page field **values**, or vault messages containing values to ElevenLabs.
- Don't put `ELEVENLABS_API_KEY` in the Electron app, renderer, `.env.example` or git. Commit only an empty `.env.example` entry.
- Don't use ElevenLabs "Agents" / Conversational AI for this. The LLM side is already handled (Anthropic, `src/config.ts`), and the approval gate must stay in Sightline's control.
- Don't edit `database/`. If you need a vault change (for example, `containsPersonalData`), ask the database owner.
- Don't let a voice failure block filling. Voice is output; the safety flow works without it.

---

## 6. Open questions to settle with the team

1. **Language**: `en-IN` is the default. Hindi and Kannada are wanted later. Check which languages the chosen TTS model and Scribe support (`GET /v1/models` and the ElevenLabs language lists) before promising them.
2. **Voice choice**: which premade voice id. Pick one that is clear at higher speech rates for screen-reader-style users.
3. **Plan**: the free tier can't use voice-library voices via API, and commercial use requires a paid plan. That's fine for the hackathon; flag it for launch.
4. **Cloud dictation setting**: add `cloudDictation: boolean` to accessibility settings? That's a database change, so coordinate with the database owner.

---

## 7. Verified ElevenLabs facts (checked 1 Dec 2026)

- **TTS models.** Flash v2.5 (`eleven_flash_v2_5`): about 75 ms latency, 32 languages, real-time oriented. Multilingual v2: higher quality, higher latency. The docs also list a newer Eleven v4 family, so check `GET /v1/models` for current IDs and keep the model configurable. https://elevenlabs.io/docs/overview/models
- **Streaming TTS endpoint.** `POST /v1/text-to-speech/{voice_id}/stream` with an `xi-api-key` header; body `text`, `model_id`, `language_code`; query `output_format`, default `mp3_44100_128`. https://elevenlabs.io/docs/api-reference/text-to-speech/stream
- **Zero retention.** `enable_logging=false` is enterprise-only; by default ElevenLabs retains data per its privacy policy. https://elevenlabs.io/docs/eleven-api/resources/zero-retention-mode
- **Realtime STT.** Scribe realtime with about 150 ms latency and 90+ languages, model `scribe_v3_live`. Client-side use is via `useScribe` from `@elevenlabs/react`, with a server-minted single-use token (`tokens.singleUse.create("realtime_scribe")`, expires after 15 minutes). https://elevenlabs.io/docs/eleven-api/guides/how-to/speech-to-text/realtime/client-side-streaming
- **Free tier.** The voice library isn't available via the API on the free tier; commercial use requires a paid plan. https://elevenlabs.io/docs/capabilities/text-to-speech
