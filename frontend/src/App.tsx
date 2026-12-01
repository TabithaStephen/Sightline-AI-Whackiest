import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AccessibilitySettings } from '@sightline/vault/contracts';
import { getSession, getVault, toVaultError } from './bridge/vault';
import type { FormDetectedPayload } from './bridge/types';
import { AppContext, type AppValue, type Screen } from './hooks/app';
import { NarratorProvider, useNarrator } from './hooks/narrator';
import { Button } from './components/ui';
import { SetupScreen } from './screens/Setup';
import { UnlockScreen } from './screens/Unlock';
import { FillScreen } from './screens/Fill';
import { SummaryScreen } from './screens/Summary';
import { ProfileScreen } from './screens/Profile';
import { SitesScreen } from './screens/Sites';
import { ActivityScreen } from './screens/Activity';
import { SettingsScreen } from './screens/Settings';
import { PrivacyScreen } from './screens/Privacy';

export const DEFAULT_SETTINGS: AccessibilitySettings = {
  fontScale: 1.5, contrast: 'high-dark', voiceRate: 1, voiceName: null,
  narrationLevel: 'full', responseLength: 'medium', language: 'en-IN',
};

/**
 * Only the appearance (size + contrast) is cached outside the vault, so the
 * unlock screen opens at the user's size. No personal data is stored here.
 */
const APPEARANCE_KEY = 'sightline.appearance';
function loadAppearance(): Partial<AccessibilitySettings> {
  try {
    const raw = window.localStorage.getItem(APPEARANCE_KEY);
    const v = raw ? JSON.parse(raw) : {};
    return { fontScale: Number(v.fontScale) || undefined, contrast: v.contrast };
  } catch {
    return {};
  }
}
function saveAppearance(s: AccessibilitySettings) {
  try {
    window.localStorage.setItem(APPEARANCE_KEY, JSON.stringify({ fontScale: s.fontScale, contrast: s.contrast }));
  } catch {
    /* storage unavailable: fine */
  }
}

export const NAV: Array<{ screen: Screen; label: string; key: string }> = [
  { screen: 'fill', label: 'Fill this page', key: '1' },
  { screen: 'profile', label: 'My details', key: '2' },
  { screen: 'sites', label: 'Approved websites', key: '3' },
  { screen: 'activity', label: 'Activity log', key: '4' },
  { screen: 'settings', label: 'Settings', key: '5' },
  { screen: 'privacy', label: 'Backup and delete', key: '6' },
];

export default function App() {
  const [settings, setSettingsState] = useState<AccessibilitySettings>(() => {
    const a = loadAppearance();
    return { ...DEFAULT_SETTINGS, ...(a.fontScale ? { fontScale: a.fontScale } : {}), ...(a.contrast ? { contrast: a.contrast } : {}) };
  });
  const setSettings = useCallback((s: AccessibilitySettings) => {
    setSettingsState(s);
    saveAppearance(s);
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--font-scale', String(Math.min(4, Math.max(1, settings.fontScale))));
    root.dataset.contrast = settings.contrast;
    root.lang = settings.language || 'en';
  }, [settings.fontScale, settings.contrast, settings.language]);

  return (
    <NarratorProvider settings={settings}>
      <Shell settings={settings} setSettings={setSettings} />
    </NarratorProvider>
  );
}

function Shell({ settings, setSettings }: { settings: AccessibilitySettings; setSettings(s: AccessibilitySettings): void }) {
  const { speak, stop, captions, supported } = useNarrator();
  const [screen, setScreen] = useState<Screen>('loading');
  const [profileId, setProfileId] = useState<string | null>(null);
  const [form, setForm] = useState<FormDetectedPayload | null>(null);
  const [summarySessionId, setSummarySessionId] = useState<string | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const screenRef = useRef(screen);
  screenRef.current = screen;

  const navigate = useCallback((s: Screen) => setScreen(s), []);

  /** App start: status() → setup | unlock | home (INTEGRATION.md §2). */
  const boot = useCallback(async () => {
    setBootError(null);
    try {
      const vault = getVault();
      const st = await vault.status();
      if (!st.initialized) return setScreen('setup');
      if (!st.unlocked) return setScreen('unlock');
      const pid = await vault.getDefaultProfileId();
      setProfileId(pid);
      setSettings(await vault.getSettings(pid));
      setScreen('fill');
    } catch (e) {
      const err = toVaultError(e);
      if (err.code === 'LOCKED') return setScreen('unlock');
      if (err.code === 'NOT_INITIALIZED') return setScreen('setup');
      setBootError(err.message);
      speak(err.message, { force: true });
    }
  }, [setSettings, speak]);

  useEffect(() => {
    void boot();
  }, [boot]);

  // Vault auto-lock → unlock screen.
  useEffect(() => {
    let off: (() => void) | undefined;
    try {
      off = getVault().onLocked(() => {
        if (screenRef.current === 'setup') return;
        setScreen('unlock');
        speak('Sightline locked to keep your details safe.', { importance: 'key' });
      });
    } catch {
      /* bridge missing: boot() reports it */
    }
    return () => off?.();
  }, [speak]);

  // Form detected (proposed session bridge).
  useEffect(() => {
    const bridge = getSession();
    if (!bridge) return;
    return bridge.onFormDetected((payload) => {
      setForm(payload);
      speak(payload.narration, { importance: 'key' });
      if (screenRef.current !== 'setup' && screenRef.current !== 'unlock' && screenRef.current !== 'loading') setScreen('fill');
    });
  }, [speak]);

  useEffect(() => {
    const bridge = getSession();
    if (!bridge?.onSessionEnded) return;
    return bridge.onSessionEnded(({ sessionId, reason }) => {
      setForm((f) => (f?.sessionId === sessionId ? null : f));
      if (reason) speak(reason, { importance: 'detail' });
    });
  }, [speak]);

  /** Stop: halt speech now and ask main to halt any fill. */
  const stopAll = useCallback(() => {
    stop();
    void getSession()?.stop().catch(() => undefined);
  }, [stop]);

  const unlocked = !['loading', 'setup', 'unlock'].includes(screen);

  const lockNow = useCallback(async () => {
    try {
      await getVault().lock();
    } catch {
      /* onLocked/boot handle it */
    }
    setScreen('unlock');
  }, []);

  // Global keys: Escape = Stop. Alt+1…6 = sections. Alt+L = lock.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        stopAll();
        return; // dialogs still get their own cancel event
      }
      if (!e.altKey || e.ctrlKey || e.metaKey || !unlocked) return;
      const item = NAV.find((n) => n.key === e.key);
      if (item) {
        e.preventDefault();
        setScreen(item.screen);
      } else if (e.key.toLowerCase() === 'l') {
        e.preventDefault();
        void lockNow();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [stopAll, unlocked, lockNow]);

  const ctx: AppValue = useMemo(
    () => ({ screen, navigate, profileId, setProfileId, settings, setSettings, form, setForm, summarySessionId, setSummarySessionId, boot }),
    [screen, navigate, profileId, settings, setSettings, form, summarySessionId, boot],
  );

  const last = captions[captions.length - 1];
  // If speech is off or on-request, let screen readers announce captions instead.
  const captionLive = !supported || settings.narrationLevel === 'on_request' ? 'polite' : 'off';

  return (
    <AppContext.Provider value={ctx}>
      <div className="app">
        <header className="topbar">
          <span className="brand">
            Sightline<span className="brand-dot" aria-hidden="true">.</span>
          </span>
          <Button className="btn-stop" onClick={stopAll} aria-keyshortcuts="Escape">
            Stop <span className="kbd" aria-hidden="true">Esc</span>
          </Button>
          {unlocked && (
            <Button onClick={() => void lockNow()} aria-keyshortcuts="Alt+L">
              Lock
            </Button>
          )}
        </header>

        <div className="layout">
          {unlocked && (
            <nav className="sidenav" aria-label="Sightline sections">
              <ul>
                {NAV.map((n) => (
                  <li key={n.screen}>
                    <button
                      type="button"
                      className="nav-btn"
                      aria-current={screen === n.screen || (n.screen === 'fill' && screen === 'summary') ? 'page' : undefined}
                      aria-keyshortcuts={`Alt+${n.key}`}
                      onClick={() => setScreen(n.screen)}
                    >
                      {n.label}
                      <span className="nav-key" aria-hidden="true">
                        Alt+{n.key}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </nav>
          )}
          <main id="main">
            {screen === 'loading' && (
              <>
                <h1 className="screen-title">Sightline</h1>
                {bootError ? (
                  <>
                    <div role="alert" className="notice notice-error">{bootError}</div>
                    <Button variant="primary" onClick={() => void boot()}>Try again</Button>
                  </>
                ) : (
                  <p role="status">Opening your secure profile…</p>
                )}
              </>
            )}
            {screen === 'setup' && <SetupScreen />}
            {screen === 'unlock' && <UnlockScreen />}
            {screen === 'fill' && <FillScreen />}
            {screen === 'summary' && <SummaryScreen />}
            {screen === 'profile' && <ProfileScreen />}
            {screen === 'sites' && <SitesScreen />}
            {screen === 'activity' && <ActivityScreen />}
            {screen === 'settings' && <SettingsScreen />}
            {screen === 'privacy' && <PrivacyScreen />}
          </main>
        </div>

        <section className="caption-bar" aria-label="What Sightline is saying">
          <p className="caption-text" aria-live={captionLive} aria-atomic="true">
            <span className="caption-label">Sightline says</span>
            {last ? last.text : 'Ready.'}
          </p>
          {last && (
            <Button variant="quiet" onClick={() => speak(last.text, { force: true, interrupt: true })}>
              Repeat
            </Button>
          )}
        </section>
      </div>
    </AppContext.Provider>
  );
}
