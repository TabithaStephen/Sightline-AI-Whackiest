import { createContext, useCallback, useContext, useState } from 'react';
import type { AccessibilitySettings, VaultErrorShape } from '@sightline/vault/contracts';
import type { FormDetectedPayload } from '../bridge/types';
import { hasCode, toVaultError } from '../bridge/vault';
import { useNarrator } from './narrator';

export type Screen =
  | 'loading' | 'setup' | 'unlock'
  | 'fill' | 'summary' | 'profile' | 'sites' | 'activity' | 'settings' | 'privacy';

export interface AppValue {
  screen: Screen;
  navigate(screen: Screen): void;
  profileId: string | null;
  setProfileId(id: string | null): void;
  settings: AccessibilitySettings;
  setSettings(s: AccessibilitySettings): void;
  /** Latest form the backend reported (proposed session bridge). */
  form: FormDetectedPayload | null;
  setForm(f: FormDetectedPayload | null): void;
  /** Session whose summary is showing. */
  summarySessionId: string | null;
  setSummarySessionId(id: string | null): void;
  /** Re-run the start-up status check (after wipe, import, etc.). */
  boot(): Promise<void>;
}

export const AppContext = createContext<AppValue | null>(null);

export function useApp(): AppValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppContext');
  return ctx;
}

/**
 * Wraps a vault call: tracks busy state, shows and speaks the error message,
 * and routes LOCKED / NOT_INITIALIZED to the right screen.
 */
export function useVaultAction() {
  const { navigate } = useApp();
  const { speak } = useNarrator();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<VaultErrorShape | null>(null);

  const run = useCallback(
    async <T,>(fn: () => Promise<T>, opts: { onError?: (e: VaultErrorShape) => boolean | void } = {}): Promise<T | undefined> => {
      setBusy(true);
      setError(null);
      try {
        return await fn();
      } catch (raw) {
        const e = toVaultError(raw);
        if (opts.onError?.(e) === true) return undefined; // handled by caller
        if (hasCode(e, 'LOCKED')) {
          navigate('unlock');
          return undefined;
        }
        if (hasCode(e, 'NOT_INITIALIZED')) {
          navigate('setup');
          return undefined;
        }
        setError(e);
        speak(e.message, { importance: 'key', interrupt: true });
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [navigate, speak],
  );

  return { run, busy, error, setError };
}
