/**
 * Electron MAIN-process wiring. No hard dependency on the `electron` package:
 * pass in the objects you already import in main.ts.
 *
 *   import { app, ipcMain, powerMonitor, safeStorage, systemPreferences, BrowserWindow } from 'electron';
 *   import { Vault, registerVaultIpc, electronSafeStorageProtector, touchIdGate, bindAutoLockToSystem } from '@sightline/vault';
 *
 *   const vault = Vault.open({
 *     path: path.join(app.getPath('userData'), 'sightline-vault.db'),
 *     deviceProtector: electronSafeStorageProtector(safeStorage),
 *     deviceUnlockGate: touchIdGate(systemPreferences),
 *   });
 *   registerVaultIpc(ipcMain, vault, () => BrowserWindow.getAllWindows());
 *   bindAutoLockToSystem(powerMonitor, vault);
 */
import { RENDERER_METHODS, VAULT_LOCKED_EVENT, vaultChannel, type IpcResult, type RendererVaultApi } from '../contracts';
import { toErrorShape, VaultError } from '../errors';
import type { DeviceKeyProtector, Vault } from '../vault';

// Structural subsets of Electron's types, so this file compiles without electron installed.
interface IpcMainLike {
  handle(channel: string, listener: (event: { senderFrame?: { url: string } | null }, ...args: any[]) => unknown): void;
  removeHandler(channel: string): void;
}
interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(enc: Buffer): string;
  /** Linux only (Electron >= 25). */
  getSelectedStorageBackend?(): string;
}
interface PowerMonitorLike {
  on(event: string, listener: () => void): unknown;
  removeListener(event: string, listener: () => void): unknown;
}
interface SystemPreferencesLike {
  canPromptTouchID?(): boolean;
  promptTouchID?(reason: string): Promise<void>;
}
interface WindowLike {
  isDestroyed(): boolean;
  webContents: { send(channel: string, ...args: unknown[]): void };
}

export interface KeychainReport {
  /** True when the OS keychain really protects the device secret. */
  secure: boolean;
  backend: string;
  reason?: string;
}

/**
 * On Linux without a running secret service (GNOME Keyring / KWallet),
 * Electron silently falls back to 'basic_text': a hard-coded password that
 * protects nothing. Treat that as "no keychain".
 */
export function describeKeychain(safeStorage: SafeStorageLike, platform: string = process.platform): KeychainReport {
  if (!safeStorage.isEncryptionAvailable()) return { secure: false, backend: 'none', reason: 'safeStorage unavailable' };
  if (platform !== 'linux') return { secure: true, backend: platform === 'darwin' ? 'keychain' : platform === 'win32' ? 'dpapi' : platform };
  const backend = safeStorage.getSelectedStorageBackend?.() ?? 'unknown';
  if (backend === 'basic_text' || backend === 'unknown')
    return { secure: false, backend, reason: 'No Linux secret service (install/start gnome-keyring or kwallet)' };
  return { secure: true, backend };
}

/**
 * OS keychain via Electron safeStorage (Keychain / DPAPI / libsecret).
 * Returns null when the keychain is missing or weak; the vault then reports a
 * warning in status().warnings instead of pretending the data is device-bound.
 * Call after app 'ready' (safeStorage isn't usable before that on Linux).
 */
export function electronSafeStorageProtector(safeStorage: SafeStorageLike, platform: string = process.platform): DeviceKeyProtector | null {
  if (!describeKeychain(safeStorage, platform).secure) return null;
  return {
    name: 'electron-safeStorage',
    protect: (data) => safeStorage.encryptString(data.toString('base64')),
    unprotect: (data) => Buffer.from(safeStorage.decryptString(data), 'base64'),
  };
}

/**
 * Lock the vault when the computer sleeps or the screen locks, not only after
 * inactivity. Pass Electron's powerMonitor (after app 'ready'). Returns an unsubscribe fn.
 */
export function bindAutoLockToSystem(powerMonitor: PowerMonitorLike, vault: Pick<Vault, 'lock'>): () => void {
  const events = ['suspend', 'lock-screen', 'shutdown'];
  const lock = () => { vault.lock(); };
  for (const e of events) powerMonitor.on(e, lock);
  return () => { for (const e of events) powerMonitor.removeListener(e, lock); };
}

/** macOS Touch ID prompt before device unlock; no-op elsewhere (Windows Hello needs a native module). */
export function touchIdGate(sp: SystemPreferencesLike): (() => Promise<void>) | undefined {
  if (!sp.canPromptTouchID?.() || !sp.promptTouchID) return undefined;
  return () => sp.promptTouchID!('unlock your Sightline profile');
}

export interface RegisterOptions {
  /**
   * Only accept calls from these renderer origins (e.g. 'app://sightline',
   * 'http://localhost:5173' in dev). Defaults to allowing all — set this in production.
   */
  allowedOrigins?: string[];
}

/**
 * Exposes the renderer-safe subset of the vault over ipcMain.handle.
 * Every call resolves to IpcResult<T>; errors are never thrown across IPC.
 * Returns a function that unregisters everything.
 */
export function registerVaultIpc(
  ipcMain: IpcMainLike,
  vault: Vault,
  getWindows: () => WindowLike[],
  opts: RegisterOptions = {},
): () => void {
  const api: RendererVaultApi = {
    status: async () => vault.status(),
    setup: (i) => vault.setup(i),
    unlockWithPin: (pin) => vault.unlockWithPin(pin),
    unlockWithDevice: () => vault.unlockWithDevice(),
    recoverWithCode: (i) => vault.recoverWithCode(i),
    changePin: (i) => vault.changePin(i),
    reauthenticate: (pin) => vault.reauthenticate(pin),
    reauthenticateWithDevice: () => vault.reauthenticateWithDevice(),
    setDeviceUnlock: (e) => vault.setDeviceUnlock(Boolean(e)),
    setAutoLockMinutes: async (m) => vault.setAutoLockMinutes(m),
    lock: async () => vault.lock(),
    listProfiles: async () => vault.listProfiles(),
    getDefaultProfileId: async () => vault.getDefaultProfileId(),
    createProfile: async (n) => vault.createProfile(n),
    renameProfile: async (i) => vault.renameProfile(i),
    deleteProfile: async (id) => vault.deleteProfile(id),
    getCatalog: async () => vault.getCatalog(),
    addCustomField: async (i) => vault.addCustomField(i),
    listFields: async (id) => vault.listFields(id),
    revealField: async (i) => vault.revealField(i),
    setField: async (i) => vault.setField(i),
    deleteField: async (i) => vault.deleteField(i),
    listSites: async (id) => vault.listSites(id),
    approveSite: async (i) => vault.approveSite(i),
    revokeSite: async (id) => vault.revokeSite(id),
    checkSite: async (i) => vault.checkSite(i),
    previewFill: async (i) => vault.previewFill(i),
    recordApproval: async (i) => vault.recordApproval(i),
    sessionSummary: async (id) => vault.sessionSummary(id),
    listActivity: async (q) => vault.listActivity(q ?? {}),
    clearActivity: async (i) => vault.clearActivity(i),
    getSettings: async (id) => vault.getSettings(id),
    updateSettings: async (i) => vault.updateSettings(i),
    exportBackup: (p) => vault.exportBackup(p),
    importBackup: (i) => vault.importBackup(i),
    wipe: async (i) => vault.wipe(i),
  };

  for (const method of RENDERER_METHODS) {
    ipcMain.handle(vaultChannel(method), async (event, ...args): Promise<IpcResult<unknown>> => {
      try {
        if (opts.allowedOrigins) {
          const url = event.senderFrame?.url ?? '';
          let origin = '';
          try { origin = new URL(url).origin; } catch { /* ignore */ }
          if (!opts.allowedOrigins.includes(origin) && !opts.allowedOrigins.some((o) => url.startsWith(o)))
            throw new VaultError('INTERNAL', 'Untrusted caller.');
        }
        const fn = api[method] as (...a: unknown[]) => Promise<unknown>;
        return { ok: true, data: await fn(...args) };
      } catch (err) {
        return { ok: false, error: toErrorShape(err) };
      }
    });
  }

  const offLock = vault.onLock(() => {
    for (const w of getWindows()) if (!w.isDestroyed()) w.webContents.send(VAULT_LOCKED_EVENT);
  });

  return () => {
    offLock();
    for (const method of RENDERER_METHODS) ipcMain.removeHandler(vaultChannel(method));
  };
}
