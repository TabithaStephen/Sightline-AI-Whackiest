import { useEffect, useId, useRef, useState } from 'react';
import type { AccessibilitySettings, VaultStatus } from '@sightline/vault/contracts';
import { getVault } from '../bridge/vault';
import { useApp, useVaultAction } from '../hooks/app';
import { useNarrator } from '../hooks/narrator';
import { Button, Checkbox, ErrorMessage, Notice, ScreenHeading, SelectField, TextField } from '../components/ui';

function Radios<T extends string>({ legend, value, options, onChange }: { legend: string; value: T; options: Array<{ value: T; label: string; hint?: string }>; onChange(v: T): void }) {
  const name = useId();
  return (
    <fieldset>
      <legend>{legend}</legend>
      {options.map((o) => (
        <div className="check" key={o.value}>
          <input type="radio" id={`${name}-${o.value}`} name={name} checked={value === o.value} onChange={() => onChange(o.value)} />
          <label htmlFor={`${name}-${o.value}`}>
            {o.label}
            {o.hint && <span className="hint">{o.hint}</span>}
          </label>
        </div>
      ))}
    </fieldset>
  );
}

function Slider({ label, value, min, max, step, format, onChange }: { label: string; value: number; min: number; max: number; step: number; format(v: number): string; onChange(v: number): void }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>
        {label}: <strong>{format(value)}</strong>
      </label>
      <input id={id} type="range" min={min} max={max} step={step} value={value} aria-valuetext={format(value)} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

export function SettingsScreen() {
  const { profileId, settings, setSettings } = useApp();
  const { speak, voices } = useNarrator();
  const { run, busy, error } = useVaultAction();
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [saved, setSaved] = useState(false);
  const pending = useRef<Partial<AccessibilitySettings>>({});
  const timer = useRef<number>();

  useEffect(() => {
    void run(async () => setStatus(await getVault().status()));
    return () => window.clearTimeout(timer.current);
  }, [run]);

  /** Apply immediately (so the user sees/hears it), persist shortly after. */
  const change = (patch: Partial<AccessibilitySettings>) => {
    setSettings({ ...settings, ...patch });
    setSaved(false);
    pending.current = { ...pending.current, ...patch };
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(async () => {
      if (!profileId) return;
      const p = pending.current;
      pending.current = {};
      const s = await run(() => getVault().updateSettings({ profileId, patch: p }));
      if (s) {
        setSettings(s);
        setSaved(true);
      }
    }, 500);
  };

  const langVoices = voices.filter((v) => v.lang.toLowerCase().startsWith((settings.language || 'en').slice(0, 2).toLowerCase()));

  return (
    <>
      <ScreenHeading speakAs="Settings.">Settings</ScreenHeading>
      <ErrorMessage error={error} />
      {saved && <Notice tone="success">Settings saved.</Notice>}

      <h2>How Sightline looks</h2>
      <Slider label="Text size" value={settings.fontScale} min={1} max={4} step={0.25} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => change({ fontScale: v })} />
      <Radios
        legend="Colours"
        value={settings.contrast}
        onChange={(v) => change({ contrast: v })}
        options={[
          { value: 'high-dark', label: 'High contrast, dark', hint: 'White and yellow on black.' },
          { value: 'high-light', label: 'High contrast, light', hint: 'Black on white.' },
          { value: 'standard', label: 'Standard' },
        ]}
      />

      <h2>How Sightline speaks</h2>
      <Radios
        legend="How much to say"
        value={settings.narrationLevel}
        onChange={(v) => {
          change({ narrationLevel: v });
          speak(v === 'full' ? 'I will tell you everything I do.' : v === 'key' ? 'I will tell you the key decisions only.' : 'I will stay quiet unless you ask.', { force: true, interrupt: true });
        }}
        options={[
          { value: 'full', label: 'Everything', hint: 'Every field read, every decision, every fill.' },
          { value: 'key', label: 'Key decisions only' },
          { value: 'on_request', label: 'Only when I ask', hint: 'Messages still appear as large text at the bottom.' },
        ]}
      />
      <Slider label="Speaking speed" value={settings.voiceRate} min={0.5} max={3} step={0.1} format={(v) => `${v.toFixed(1)} times`} onChange={(v) => change({ voiceRate: v })} />
      <SelectField
        label="Voice"
        value={settings.voiceName ?? ''}
        onChange={(e) => change({ voiceName: e.target.value || null })}
        options={[{ value: '', label: 'Default voice' }, ...langVoices.map((v) => ({ value: v.name, label: `${v.name} (${v.lang})` }))]}
      />
      <SelectField
        label="Language"
        value={settings.language}
        onChange={(e) => change({ language: e.target.value })}
        options={[
          { value: 'en-IN', label: 'English (India)' },
          { value: 'en-GB', label: 'English (UK)' },
          { value: 'en-US', label: 'English (US)' },
          { value: 'hi-IN', label: 'Hindi' },
        ]}
      />
      <Radios
        legend="Length of explanations"
        value={settings.responseLength}
        onChange={(v) => change({ responseLength: v })}
        options={[
          { value: 'short', label: 'Short' },
          { value: 'medium', label: 'Medium' },
          { value: 'detailed', label: 'Detailed' },
        ]}
      />
      <div className="actions">
        <Button onClick={() => speak('This is how I sound. You can change my speed and voice here.', { force: true, interrupt: true })}>Test the voice</Button>
      </div>

      <h2>Security</h2>
      {status && (
        <>
          <SelectField
            label="Lock automatically after"
            value={String(status.autoLockMinutes)}
            onChange={async (e) => {
              const st = await run(() => getVault().setAutoLockMinutes(Number(e.target.value)));
              if (st) {
                setStatus(st);
                speak(`Sightline will lock after ${st.autoLockMinutes} minutes without use.`, { importance: 'key' });
              }
            }}
            options={[1, 2, 5, 10, 15, 30, 60, 240].map((m) => ({ value: String(m), label: m < 60 ? `${m} minute${m === 1 ? '' : 's'}` : `${m / 60} hour${m === 60 ? '' : 's'}` }))}
          />
          {status.deviceUnlockAvailable && (
            <Checkbox
              label="Unlock with this device (fingerprint, face or device password)"
              checked={status.deviceUnlockEnabled}
              disabled={busy}
              onChange={async (e) => {
                const st = await run(() => getVault().setDeviceUnlock(e.target.checked));
                if (st) {
                  setStatus(st);
                  speak(st.deviceUnlockEnabled ? 'Device unlock is on.' : 'Device unlock is off. You will use your PIN.', { importance: 'key' });
                }
              }}
            />
          )}
        </>
      )}
      <ChangePin />
    </>
  );
}

function ChangePin() {
  const { speak } = useNarrator();
  const { run, busy, error } = useVaultAction();
  const [oldPin, setOld] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [mismatch, setMismatch] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async () => {
    setDone(false);
    if (pin !== pin2) {
      setMismatch("The two new PINs don't match.");
      speak("The two new PINs don't match.", { interrupt: true });
      return;
    }
    setMismatch(null);
    const ok = await run(async () => {
      await getVault().changePin({ oldPin, newPin: pin });
      return true;
    });
    if (ok) {
      setOld('');
      setPin('');
      setPin2('');
      setDone(true);
      speak('Your PIN has been changed.', { importance: 'key', interrupt: true });
    }
  };

  return (
    <form
      className="card"
      aria-labelledby="pin-h"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h3 id="pin-h">Change PIN</h3>
      <TextField label="Current PIN" type="password" value={oldPin} onChange={(e) => setOld(e.target.value)} autoComplete="current-password" required />
      <TextField label="New PIN" hint="At least 6 characters." type="password" value={pin} onChange={(e) => setPin(e.target.value)} autoComplete="new-password" required />
      <TextField label="New PIN again" type="password" value={pin2} onChange={(e) => setPin2(e.target.value)} autoComplete="new-password" required error={mismatch} />
      <ErrorMessage error={error} />
      {done && <Notice tone="success">PIN changed.</Notice>}
      <div className="actions">
        <Button type="submit" busy={busy} disabled={!oldPin || !pin || !pin2}>
          Change PIN
        </Button>
      </div>
    </form>
  );
}
