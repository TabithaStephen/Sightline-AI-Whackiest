# `@sightline/vault` — Sightline database layer

The on-device **Profile Vault** from the concept doc (§8, §11): an encrypted SQLite
database plus the safety rules around it. It runs inside the **Electron main
process**. The React overlay reaches it through a typed IPC bridge, and the
browser bridge never touches it directly.

> Backend and frontend teams: read **[INTEGRATION.md](./INTEGRATION.md)**. It covers
> the API you call, the IPC channels and the fill flow.

## What's in it

| Area | What the database does |
|---|---|
| Profile Vault | Stores the user's details (identity, contact, address, travel, emergency, documents) **encrypted with AES-256-GCM**, one ciphertext per value, each tied to its row. |
| Sensitivity | Every detail is `standard` or `sensitive`. Passport and ID details are always sensitive (a SQLite trigger enforces this), are masked on screen, and need their **own single-use approval each time** before filling. |
| Never stored | Passwords, card numbers/CVV/expiry, OTPs, UPI PIN and Aadhaar are rejected by TypeScript checks **and** SQLite triggers. A Luhn-valid card number typed into any field is rejected too. |
| Approved websites | Fill only on approved sites (scheme + host + port). Site addresses are **stored encrypted**, and exact lookups use a keyed HMAC so the file doesn't reveal where you browse. Look-alike detection (homoglyphs, typos, `brand.com.evil.net`, IDN/punycode) produces a sentence the overlay can speak: *"Careful: skyb00k.in looks like SkyBook, but it is a different website."* |
| Approval gate | `revealForFill()` is **the only way a value leaves the vault for a website**. It needs an active session on a still-approved site plus an unexpired user approval that covers that field. |
| Verify / undo / summary | Each fill is recorded. The browser bridge reports read-back success or failure, and the page's previous value is kept encrypted so the fill can be undone. |
| Activity log | Encrypted on-device log behind narration replay. Vault events are logged automatically. Sensitive values that end up in any message are masked before they are written. |
| AI boundary | `describeProfileForAI()` returns field keys, labels and `hasValue` only, never values (concept §8: "The AI service receives page structure and field labels, not the stored values"). |
| Field catalog | 31 storable fields, plus 8 never-store entries so the matcher can recognise them and refuse them, each with HTML `autocomplete` tokens and label synonyms for **deterministic matching first** (concept §11), plus custom fields from the missing-detail flow. |
| Accessibility settings | Font scale, contrast, voice rate/voice, narration level (`full` / `key` / `on_request`), response length, language. |
| Lock & recovery | PIN unlock (scrypt), optional biometric/device unlock, auto-lock after inactivity **and when the computer sleeps or the screen locks**, back-off after wrong PINs, a one-time **recovery code**, encrypted export/import backup, and full wipe. |
| PIN re-check | Showing a sensitive detail, exporting a backup and turning on device unlock all need the PIN (or biometrics) **within the last 60 seconds**, so someone at an unlocked laptop can't read the passport number. |
| Backup safety | Imports check the file's size, encryption settings and contents before touching anything, so a crafted backup can't freeze the app or smuggle in blocked data. |

## Key management

```
                     ┌─────────── DEK (random 256-bit) ───────────┐
                     │ encrypts every *_enc column (AES-256-GCM) │
                     └──────────────────────────────────────────────┘
      wrapped by ▲                    ▲                        ▲
  scrypt(PIN) ⊕ device secret   scrypt(recovery code)    OS keychain only
  (OS keychain via safeStorage)  (shown once at setup)    (opt-in biometric unlock)
```

- **PIN + device secret**: a copied `.db` file cannot be brute-forced offline from the PIN alone, because the PIN key is mixed with a secret held in the OS keychain (Electron `safeStorage`: Keychain, DPAPI or libsecret).
- **Recovery code**: 25 characters in Crockford base32 (easy to read aloud). It works on a new machine and resets the PIN.
- **Weak keychains are detected.** On Linux without GNOME Keyring or KWallet, Electron falls back to a fake keychain. The vault treats that as no keychain and puts a spoken warning in `status().warnings`.
- **Still plaintext**: field keys (which *kinds* of detail exist), sensitivity levels, statuses and timestamps. These are needed for the database's own safety triggers. Whole-file encryption (SQLCipher) is the remaining upgrade.

## Quick start

```bash
cd database
npm install                     # better-sqlite3 (native) + dev tools
npm test                        # 45 tests (uses Node's built-in node:sqlite; no native build needed)
npm run typecheck               # src + tests + scripts
npm run build                   # -> dist/
npm run seed:demo -- ./sightline-demo.db 482915 http://localhost:5173
npm run schema:dump             # regenerate schema/schema.sql
```

better-sqlite3 v13 is built on N-API and ships prebuilt binaries, so it works in Electron **without** `@electron/rebuild` and without C++ build tools. (v12 and older had to be rebuilt for every Electron version and don't compile against Electron 45.)

If better-sqlite3 cannot be loaded, the vault falls back to Node's built-in `node:sqlite` (Node ≥ 22.5). The two drivers are interchangeable here.

### Automatic checks on GitHub

`.github/workflows/database.yml` runs on every push that touches `database/`:

- the full test suite on **Windows, macOS and Linux**, once with each driver;
- an **Electron smoke test** (`scripts/electron-smoke.cjs`) that runs the vault inside the latest Electron's own runtime, with no native rebuild, which is how the real app runs it.

Results are in the repo's **Actions** tab.

## Layout

```
database/
├─ src/
│  ├─ vault.ts            Vault class: every operation + the safety rules
│  ├─ contracts.ts        Shared types, error codes, IPC channel names (no runtime deps; frontend-safe)
│  ├─ migrations.ts       Schema (source of truth). Add a migration; never edit a shipped one
│  ├─ catalog.ts          Built-in field catalog: autocomplete tokens, synonyms, sensitivity, never-store
│  ├─ crypto.ts           AES-256-GCM, scrypt, HKDF key mixing, recovery codes
│  ├─ domain.ts           URL parsing, approved-site matching, look-alike heuristics
│  ├─ values.ts           Normalisation (dates DD/MM/YYYY → ISO, phones, emails, enums), masking, Luhn
│  ├─ driver.ts           better-sqlite3 / node:sqlite adapter
│  └─ ipc/
│     ├─ electron-main.ts registerVaultIpc(), safeStorage protector, Touch ID gate
│     └─ preload.ts       exposeVault() → window.sightline.vault
├─ schema/schema.sql      Generated reference DDL
├─ scripts/               seed-demo.ts, dump-schema.ts
└─ test/                  node:test suite (lifecycle, crypto at rest, approvals, look-alikes, IPC…)
```

## Tables

| Table | Purpose |
|---|---|
| `vault_meta` | Singleton: wrapped DEKs, KDF params, failed-unlock counter, auto-lock minutes |
| `field_catalog` | Canonical details plus custom ones; `never_store`, `default_sensitivity`, `autocomplete`, `synonyms` |
| `profiles` | One per person (multi-profile is a stretch goal; there is always one default) |
| `profile_fields` | `value_enc` per (profile, field); sensitivity; source (`setup`/`voice`/`typed`/`form_prompt`/`import`) |
| `accessibility_settings` | Per-profile UI and voice preferences |
| `approved_sites` | Encrypted site (`site_enc`), HMAC lookup key (`origin_index`), `include_subdomains`, revocation |
| `fill_sessions` | One form task on one page; `active` or `blocked` (with reason); encrypted origin and page title |
| `approvals` | Every yes/no: `fill_batch`, `sensitive_field` (single use, 60 s), `final_action`, `save_detail` |
| `fills` | What went into which page field; `revealed → verified / rejected → undone`; encrypted previous value |
| `activity_log` | Encrypted narration and audit messages with `stage` and `importance` (`key`/`detail`) |

## Decisions worth knowing

- **Aadhaar is blocked** in the MVP (concept §16 flags it under the DPDP Act). To allow it, remove `blocked.aadhaar_number` from `catalog.ts` and add it as a sensitive `documents.*` field.
- **The vault never submits or pays.** `final_action` approvals are recorded for the audit trail and cannot reveal values.
- **Approvals don't cross sessions.** A new page means a new session, so it needs a new approval.
- **Plain `http` is accepted only for `localhost`**, which is the controlled demo site.
- **Schema v2 clears approved sites and sessions** when it upgrades an older database: they couldn't be encrypted without the PIN. Profile details and settings are kept. That is fine before launch; after launch, upgrades must convert data on the next unlock instead.
