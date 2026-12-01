/**
 * Electron PRELOAD script helper. Exposes `window.sightline.vault` to the
 * React renderer with contextIsolation on.
 *
 *   // preload.ts
 *   import { contextBridge, ipcRenderer } from 'electron';
 *   import { exposeVault } from '@sightline/vault/preload';
 *   exposeVault(contextBridge, ipcRenderer);
 *
 * In the renderer every method returns a Promise and REJECTS with a
 * VaultErrorShape ({ code, message, retryAt? }) on failure, so frontend code
 * can just `try { await vault.setField(...) } catch (e) { speak(e.message) }`.
 */
import { RENDERER_METHODS, VAULT_LOCKED_EVENT, vaultChannel, type IpcResult, type RendererVaultApi } from '../contracts';

interface ContextBridgeLike {
  exposeInMainWorld(key: string, api: unknown): void;
}
interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(channel: string, listener: (...args: unknown[]) => void): unknown;
  removeListener(channel: string, listener: (...args: unknown[]) => void): unknown;
}

export interface SightlineVaultBridge extends RendererVaultApi {
  /** Fires when the vault locks (auto-lock or manual). Returns an unsubscribe fn. */
  onLocked(cb: () => void): () => void;
}

export function createVaultBridge(ipcRenderer: IpcRendererLike): SightlineVaultBridge {
  const bridge: Record<string, unknown> = {};
  for (const method of RENDERER_METHODS) {
    bridge[method] = async (...args: unknown[]) => {
      const res = (await ipcRenderer.invoke(vaultChannel(method), ...args)) as IpcResult<unknown>;
      if (res.ok) return res.data;
      throw res.error;
    };
  }
  bridge.onLocked = (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on(VAULT_LOCKED_EVENT, listener);
    return () => ipcRenderer.removeListener(VAULT_LOCKED_EVENT, listener);
  };
  return bridge as unknown as SightlineVaultBridge;
}

export function exposeVault(contextBridge: ContextBridgeLike, ipcRenderer: IpcRendererLike): void {
  contextBridge.exposeInMainWorld('sightline', { vault: createVaultBridge(ipcRenderer) });
}

/** Renderer-side typing: add `/// <reference types="@sightline/vault/window" />` or copy this. */
declare global {
  interface Window {
    sightline: { vault: SightlineVaultBridge };
  }
}
