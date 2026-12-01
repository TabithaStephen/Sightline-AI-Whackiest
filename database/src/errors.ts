import type { VaultErrorCode, VaultErrorShape } from './contracts';

export class VaultError extends Error {
  readonly code: VaultErrorCode;
  readonly retryAt?: string;

  constructor(code: VaultErrorCode, message: string, extra?: { retryAt?: string }) {
    super(message);
    this.name = 'VaultError';
    this.code = code;
    this.retryAt = extra?.retryAt;
  }

  toJSON(): VaultErrorShape {
    return { code: this.code, message: this.message, ...(this.retryAt ? { retryAt: this.retryAt } : {}) };
  }
}

/** Translate raw SQLite errors (incl. our trigger RAISEs) into VaultErrors. */
export function mapSqlError(err: unknown): never {
  if (err instanceof VaultError) throw err;
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('SIGHTLINE_NEVER_STORE'))
    throw new VaultError('NEVER_STORE', 'Sightline never stores passwords, card details, one-time passcodes or Aadhaar numbers.');
  if (msg.includes('SIGHTLINE_SENSITIVITY_FLOOR'))
    throw new VaultError('SENSITIVITY_FLOOR', 'This detail is always treated as sensitive.');
  if (msg.includes('CHECK constraint failed')) throw new VaultError('INVALID_INPUT', `Invalid value (${msg}).`);
  if (msg.includes('FOREIGN KEY constraint failed')) throw new VaultError('NOT_FOUND', 'Referenced record does not exist.');
  throw new VaultError('INTERNAL', msg);
}

export function toErrorShape(err: unknown): VaultErrorShape {
  if (err instanceof VaultError) return err.toJSON();
  return { code: 'INTERNAL', message: err instanceof Error ? err.message : String(err) };
}
