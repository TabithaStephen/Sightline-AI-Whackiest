import type { VaultErrorCode, VaultErrorShape } from '@sightline/vault/contracts';
import type { SessionBridge, VaultBridge } from './types';

/** The single entry point to the vault. Every call goes through window.sightline.vault. */
export function getVault(): VaultBridge {
  const api = window.sightline?.vault;
  if (!api) {
    const err: VaultErrorShape = { code: 'INTERNAL', message: 'Sightline could not reach its secure storage. Please restart the app.' };
    throw err;
  }
  return api;
}

/** Optional until the backend ships it. Screens degrade gracefully without it. */
export function getSession(): SessionBridge | null {
  return window.sightline?.session ?? null;
}

export function isVaultError(e: unknown): e is VaultErrorShape {
  return typeof e === 'object' && e !== null && 'code' in e && 'message' in e && typeof (e as VaultErrorShape).message === 'string';
}

/** Normalise anything thrown into a VaultErrorShape whose message is safe to speak. */
export function toVaultError(e: unknown): VaultErrorShape {
  if (isVaultError(e)) return e;
  return { code: 'INTERNAL', message: 'Something went wrong. Please try again.' };
}

export function hasCode(e: unknown, ...codes: VaultErrorCode[]): boolean {
  return isVaultError(e) && codes.includes(e.code);
}
