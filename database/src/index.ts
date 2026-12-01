export * from './contracts';
export { Vault, type DeviceKeyProtector, type VaultOptions } from './vault';
export { VaultError, toErrorShape } from './errors';
export { BUILTIN_FIELDS, NEVER_STORE_AUTOCOMPLETE, type CatalogSeed } from './catalog';
export { parseSite, looksLike, isSecureEnough } from './domain';
export { maskValue, normalizeDate } from './values';
export { openDatabase, type SqlDriver, type DriverName } from './driver';
export { MIGRATIONS } from './migrations';
export { registerVaultIpc, electronSafeStorageProtector, touchIdGate } from './ipc/electron-main';
