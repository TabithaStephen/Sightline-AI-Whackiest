/**
 * Minimal synchronous SQLite driver interface.
 *
 * Both `better-sqlite3` (recommended inside Electron) and Node's built-in
 * `node:sqlite` (`DatabaseSync`, Node >= 22.5) already satisfy this shape, so the
 * vault works with either without an adapter layer. Only positional `?`
 * parameters are used, and booleans/undefined are never bound, so the two
 * drivers behave identically.
 */
import { createRequire } from 'node:module';

export type SqlParam = string | number | bigint | null | Uint8Array;

export interface RunResult {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}

export interface SqlStatement {
  run(...params: SqlParam[]): RunResult;
  get(...params: SqlParam[]): unknown;
  all(...params: SqlParam[]): unknown[];
}

export interface SqlDriver {
  exec(sql: string): void;
  prepare(sql: string): SqlStatement;
  close(): void;
}

export type DriverName = 'better-sqlite3' | 'node:sqlite';

const req = createRequire(__filename);

/**
 * Open a SQLite database file. Tries better-sqlite3 first (what the Electron
 * app should ship with), then falls back to node:sqlite (handy for tests,
 * scripts and CI where native modules are not built).
 */
export function openDatabase(path: string, prefer?: DriverName): { db: SqlDriver; driver: DriverName } {
  const order: DriverName[] = prefer
    ? [prefer, prefer === 'better-sqlite3' ? 'node:sqlite' : 'better-sqlite3']
    : ['better-sqlite3', 'node:sqlite'];
  const errors: string[] = [];
  for (const name of order) {
    try {
      if (name === 'better-sqlite3') {
        const Better = req('better-sqlite3');
        return { db: new Better(path) as SqlDriver, driver: name };
      }
      const { DatabaseSync } = req('node:sqlite');
      return { db: new DatabaseSync(path) as SqlDriver, driver: name };
    } catch (err) {
      errors.push(`${name}: ${(err as Error).message}`);
    }
  }
  throw new Error(`No SQLite driver available.\n${errors.join('\n')}`);
}

/** Apply connection-level settings the vault relies on. */
export function configureConnection(db: SqlDriver, inMemory: boolean): void {
  if (!inMemory) db.exec('PRAGMA journal_mode = WAL;');
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA secure_delete = ON;
    PRAGMA busy_timeout = 3000;
  `);
}

/** Run `fn` inside a transaction; rolls back on throw. Not re-entrant. */
export function transaction<T>(db: SqlDriver, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/** node:sqlite returns Uint8Array for BLOBs, better-sqlite3 returns Buffer. */
export function toBuffer(v: unknown): Buffer {
  if (Buffer.isBuffer(v)) return v;
  if (v instanceof Uint8Array) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  throw new TypeError('Expected BLOB column');
}
