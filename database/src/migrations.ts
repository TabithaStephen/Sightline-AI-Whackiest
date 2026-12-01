/**
 * Schema migrations. Each entry runs once, in order, inside a transaction.
 * NEVER edit a migration that has shipped — add a new one.
 *
 * Plaintext vs encrypted columns:
 *   Encrypted (*_enc BLOB): profile values, previous page values (for undo),
 *   page titles and narration/activity messages.
 *   Plaintext: structure needed for lookups and safety checks — field keys,
 *   sensitivity levels, approved site hosts, timestamps, statuses.
 */
import type { SqlDriver } from './driver';
import { transaction } from './driver';

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'init',
    sql: /* sql */ `
-- Singleton row holding the wrapped data key and lock state.
CREATE TABLE vault_meta (
  id                      INTEGER PRIMARY KEY CHECK (id = 1),
  created_at              TEXT    NOT NULL,
  kdf_params              TEXT    NOT NULL,               -- JSON {N,r,p}
  pin_salt                BLOB    NOT NULL,
  dek_wrapped_pin         BLOB    NOT NULL,
  recovery_salt           BLOB    NOT NULL,
  dek_wrapped_recovery    BLOB    NOT NULL,
  device_secret_protected BLOB,                           -- protected by OS keychain; NULL in dev/tests
  dek_wrapped_device      BLOB,                           -- set only when biometric/device unlock is enabled
  failed_unlocks          INTEGER NOT NULL DEFAULT 0,
  locked_until            TEXT,
  auto_lock_minutes       INTEGER NOT NULL DEFAULT 5 CHECK (auto_lock_minutes BETWEEN 1 AND 240)
);

-- Canonical list of profile details Sightline understands. Also drives
-- deterministic field matching (autocomplete tokens + label synonyms).
CREATE TABLE field_catalog (
  key                 TEXT    PRIMARY KEY,                -- e.g. 'identity.given_name'
  category            TEXT    NOT NULL CHECK (category IN
                        ('identity','contact','address','travel','emergency','documents','custom','blocked')),
  label               TEXT    NOT NULL,                   -- spoken/display label, e.g. 'First name'
  default_sensitivity TEXT    NOT NULL CHECK (default_sensitivity IN ('standard','sensitive')),
  never_store         INTEGER NOT NULL DEFAULT 0 CHECK (never_store IN (0,1)),
  value_format        TEXT    NOT NULL DEFAULT 'text' CHECK (value_format IN
                        ('text','date','email','tel','enum','country','airport')),
  enum_values         TEXT    NOT NULL DEFAULT '[]',      -- JSON array for value_format='enum'
  autocomplete        TEXT    NOT NULL DEFAULT '[]',      -- JSON array of HTML autocomplete tokens
  synonyms            TEXT    NOT NULL DEFAULT '[]',      -- JSON array of lower-case label phrases
  is_builtin          INTEGER NOT NULL DEFAULT 1 CHECK (is_builtin IN (0,1)),
  sort_order          INTEGER NOT NULL DEFAULT 1000
);

CREATE TABLE profiles (
  id           TEXT    PRIMARY KEY,                        -- UUID
  display_name TEXT    NOT NULL,
  is_default   INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  created_at   TEXT    NOT NULL,
  updated_at   TEXT    NOT NULL
);
CREATE UNIQUE INDEX profiles_one_default ON profiles(is_default) WHERE is_default = 1;

CREATE TABLE profile_fields (
  id          INTEGER PRIMARY KEY,
  profile_id  TEXT    NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  field_key   TEXT    NOT NULL REFERENCES field_catalog(key),
  value_enc   BLOB    NOT NULL,                            -- AES-GCM, AAD 'pf|<profile_id>|<field_key>'
  sensitivity TEXT    NOT NULL CHECK (sensitivity IN ('standard','sensitive')),
  source      TEXT    NOT NULL CHECK (source IN ('setup','voice','typed','form_prompt','import')),
  created_at  TEXT    NOT NULL,
  updated_at  TEXT    NOT NULL,
  UNIQUE (profile_id, field_key)
);

-- Hard guarantee: passwords, card data, OTPs etc. can never be written,
-- even by a buggy caller that bypasses the TypeScript checks.
CREATE TRIGGER profile_fields_never_store_ins BEFORE INSERT ON profile_fields
WHEN (SELECT never_store FROM field_catalog WHERE key = NEW.field_key) = 1
BEGIN SELECT RAISE(ABORT, 'SIGHTLINE_NEVER_STORE'); END;

CREATE TRIGGER profile_fields_never_store_upd BEFORE UPDATE OF field_key ON profile_fields
WHEN (SELECT never_store FROM field_catalog WHERE key = NEW.field_key) = 1
BEGIN SELECT RAISE(ABORT, 'SIGHTLINE_NEVER_STORE'); END;

-- A detail that is sensitive by default (passport, ID) can never be downgraded.
CREATE TRIGGER profile_fields_sensitivity_floor_ins BEFORE INSERT ON profile_fields
WHEN NEW.sensitivity = 'standard'
 AND (SELECT default_sensitivity FROM field_catalog WHERE key = NEW.field_key) = 'sensitive'
BEGIN SELECT RAISE(ABORT, 'SIGHTLINE_SENSITIVITY_FLOOR'); END;

CREATE TRIGGER profile_fields_sensitivity_floor_upd BEFORE UPDATE ON profile_fields
WHEN NEW.sensitivity = 'standard'
 AND (SELECT default_sensitivity FROM field_catalog WHERE key = NEW.field_key) = 'sensitive'
BEGIN SELECT RAISE(ABORT, 'SIGHTLINE_SENSITIVITY_FLOOR'); END;

-- Applied to Sightline's own UI and voice, not filled into websites.
CREATE TABLE accessibility_settings (
  profile_id      TEXT    PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  font_scale      REAL    NOT NULL DEFAULT 1.5  CHECK (font_scale BETWEEN 1.0 AND 4.0),
  contrast        TEXT    NOT NULL DEFAULT 'high-dark' CHECK (contrast IN ('standard','high-dark','high-light')),
  voice_rate      REAL    NOT NULL DEFAULT 1.0  CHECK (voice_rate BETWEEN 0.5 AND 3.0),
  voice_name      TEXT,
  narration_level TEXT    NOT NULL DEFAULT 'full' CHECK (narration_level IN ('full','key','on_request')),
  response_length TEXT    NOT NULL DEFAULT 'short' CHECK (response_length IN ('short','medium','detailed')),
  language        TEXT    NOT NULL DEFAULT 'en-IN',
  updated_at      TEXT    NOT NULL
);

-- Websites the user allows Sightline to fill on. Matched on scheme+host+port.
CREATE TABLE approved_sites (
  id                 INTEGER PRIMARY KEY,
  profile_id         TEXT    NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  scheme             TEXT    NOT NULL CHECK (scheme IN ('https','http')),
  host               TEXT    NOT NULL,                    -- lower-case, punycode (ASCII) form
  port               TEXT    NOT NULL DEFAULT '',         -- '' = default port
  include_subdomains INTEGER NOT NULL DEFAULT 0 CHECK (include_subdomains IN (0,1)),
  display_name       TEXT,
  approved_at        TEXT    NOT NULL,
  last_used_at       TEXT,
  revoked_at         TEXT,
  UNIQUE (profile_id, scheme, host, port)
);

-- One "task" on one page: detect -> match -> approve -> fill -> verify.
CREATE TABLE fill_sessions (
  id             TEXT PRIMARY KEY,                         -- UUID
  profile_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  site_id        INTEGER REFERENCES approved_sites(id) ON DELETE SET NULL,
  scheme         TEXT NOT NULL,
  host           TEXT NOT NULL,
  port           TEXT NOT NULL DEFAULT '',
  page_title_enc BLOB,
  status         TEXT NOT NULL CHECK (status IN ('active','completed','abandoned','blocked')),
  block_reason   TEXT,
  started_at     TEXT NOT NULL,
  ended_at       TEXT
);
CREATE INDEX fill_sessions_profile ON fill_sessions(profile_id, started_at);

-- Every explicit user decision. Sensitive-field approvals are single-use.
CREATE TABLE approvals (
  id          TEXT PRIMARY KEY,                            -- UUID
  session_id  TEXT NOT NULL REFERENCES fill_sessions(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('fill_batch','sensitive_field','final_action','save_detail')),
  field_keys  TEXT NOT NULL DEFAULT '[]',                  -- JSON array
  decision    TEXT NOT NULL CHECK (decision IN ('approved','denied')),
  method      TEXT NOT NULL CHECK (method IN ('voice','keyboard','tap')),
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  consumed_at TEXT
);
CREATE INDEX approvals_session ON approvals(session_id);

-- What was put into which page field, so it can be verified, summarised and undone.
CREATE TABLE fills (
  id                 INTEGER PRIMARY KEY,
  session_id         TEXT NOT NULL REFERENCES fill_sessions(id) ON DELETE CASCADE,
  approval_id        TEXT NOT NULL REFERENCES approvals(id) ON DELETE CASCADE,
  field_key          TEXT NOT NULL REFERENCES field_catalog(key),
  page_field_ref     TEXT NOT NULL,                        -- selector/id supplied by the browser bridge
  page_label         TEXT,                                 -- label as shown on the page
  previous_value_enc BLOB,                                 -- page value before fill, for undo
  status             TEXT NOT NULL CHECK (status IN ('revealed','verified','rejected','undone')),
  error              TEXT,
  revealed_at        TEXT NOT NULL,
  completed_at       TEXT,
  undone_at          TEXT
);
CREATE INDEX fills_session ON fills(session_id);

-- On-device activity log; also the replay source for narration.
CREATE TABLE activity_log (
  id          INTEGER PRIMARY KEY,
  profile_id  TEXT REFERENCES profiles(id) ON DELETE CASCADE,
  session_id  TEXT REFERENCES fill_sessions(id) ON DELETE SET NULL,
  ts          TEXT NOT NULL,
  stage       TEXT NOT NULL CHECK (stage IN
                ('detect','read','match','missing','approval','fill','verify','undo',
                 'error','blocked','explain','compare','vault','stop','final_action')),
  importance  TEXT NOT NULL DEFAULT 'detail' CHECK (importance IN ('key','detail')),
  field_key   TEXT,
  message_enc BLOB NOT NULL                                -- AES-GCM, AAD 'log|<ts>|<stage>'
);
CREATE INDEX activity_log_ts ON activity_log(profile_id, ts);
CREATE INDEX activity_log_session ON activity_log(session_id, ts);
`,
  },
  {
    version: 2,
    name: 'encrypt-site-metadata',
    // Approved websites and session origins reveal browsing habits, so they are
    // now encrypted. Exact lookups use a keyed HMAC "blind index" derived from
    // the data key, so the hash can't be precomputed for known sites.
    //
    // Pre-launch upgrade: existing approved sites and fill sessions are cleared
    // (they cannot be encrypted without the PIN, which migrations don't have).
    // Profile details, settings and the activity log are untouched.
    sql: /* sql */ `
DROP TABLE fills;
DROP TABLE approvals;
DROP TABLE fill_sessions;
DROP TABLE approved_sites;

CREATE TABLE approved_sites (
  id                 INTEGER PRIMARY KEY,
  profile_id         TEXT    NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  origin_index       TEXT    NOT NULL,                    -- HMAC-SHA256(index key, origin), hex
  site_enc           BLOB    NOT NULL,                    -- AES-GCM JSON {scheme,host,port,displayName}
  include_subdomains INTEGER NOT NULL DEFAULT 0 CHECK (include_subdomains IN (0,1)),
  approved_at        TEXT    NOT NULL,
  last_used_at       TEXT,
  revoked_at         TEXT,
  UNIQUE (profile_id, origin_index)
);

CREATE TABLE fill_sessions (
  id             TEXT PRIMARY KEY,
  profile_id     TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  site_id        INTEGER REFERENCES approved_sites(id) ON DELETE SET NULL,
  origin_enc     BLOB NOT NULL,                            -- AES-GCM origin of the page
  page_title_enc BLOB,
  status         TEXT NOT NULL CHECK (status IN ('active','completed','abandoned','blocked')),
  block_reason   TEXT,
  started_at     TEXT NOT NULL,
  ended_at       TEXT
);
CREATE INDEX fill_sessions_profile ON fill_sessions(profile_id, started_at);

CREATE TABLE approvals (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL REFERENCES fill_sessions(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('fill_batch','sensitive_field','final_action','save_detail')),
  field_keys  TEXT NOT NULL DEFAULT '[]',
  decision    TEXT NOT NULL CHECK (decision IN ('approved','denied')),
  method      TEXT NOT NULL CHECK (method IN ('voice','keyboard','tap')),
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  consumed_at TEXT
);
CREATE INDEX approvals_session ON approvals(session_id);

CREATE TABLE fills (
  id                 INTEGER PRIMARY KEY,
  session_id         TEXT NOT NULL REFERENCES fill_sessions(id) ON DELETE CASCADE,
  approval_id        TEXT NOT NULL REFERENCES approvals(id) ON DELETE CASCADE,
  field_key          TEXT NOT NULL REFERENCES field_catalog(key),
  page_field_ref     TEXT NOT NULL,
  page_label         TEXT,
  previous_value_enc BLOB,
  status             TEXT NOT NULL CHECK (status IN ('revealed','verified','rejected','undone')),
  error              TEXT,
  revealed_at        TEXT NOT NULL,
  completed_at       TEXT,
  undone_at          TEXT
);
CREATE INDEX fills_session ON fills(session_id);
`,
  },
];

export function currentVersion(db: SqlDriver): number {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number | bigint };
  return Number(row.user_version);
}

export function migrate(db: SqlDriver): { from: number; to: number } {
  const from = currentVersion(db);
  for (const m of MIGRATIONS) {
    if (m.version <= from) continue;
    transaction(db, () => {
      db.exec(m.sql);
      db.exec(`PRAGMA user_version = ${m.version}`);
    });
  }
  return { from, to: currentVersion(db) };
}
