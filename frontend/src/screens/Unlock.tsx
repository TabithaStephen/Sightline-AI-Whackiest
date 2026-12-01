import { useEffect, useState } from 'react';
import type { VaultErrorShape, VaultStatus } from '@sightline/vault/contracts';
import { getVault } from '../bridge/vault';
import { useApp, useVaultAction } from '../hooks/app';
import { useNarrator } from '../hooks/narrator';
import { Button, Checkbox, ErrorMessage, ScreenHeading, TextField, useCountdown } from '../components/ui';
import { plural } from '../lib/format';

export function UnlockScreen() {
  const { boot } = useApp();
  const { speak } = useNarrator();
  const { run, busy, error, setError } = useVaultAction();
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [pin, setPin] = useState('');
  const [show, setShow] = useState(false);
  const [retryAt, setRetryAt] = useState<string | null>(null);
  const [mode, setMode] = useState<'pin' | 'recover'>('pin');
  const wait = useCountdown(retryAt);

  // Background status read: deliberately not through run(), so the Unlock button never looks busy.
  useEffect(() => {
    let live = true;
    getVault()
      .status()
      .then((st) => {
        if (!live) return;
        setStatus(st);
        if (st.lockedUntil && Date.parse(st.lockedUntil) > Date.now()) setRetryAt(st.lockedUntil);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (retryAt && wait === 0) {
      setRetryAt(null);
      speak('You can try your PIN again now.', { importance: 'key' });
    }
  }, [wait, retryAt, speak]);

  const onError = (e: VaultErrorShape) => {
    if (e.code === 'RATE_LIMITED' && e.retryAt) setRetryAt(e.retryAt);
    if (e.code === 'DEVICE_UNLOCK_UNAVAILABLE') setStatus((s) => (s ? { ...s, deviceUnlockEnabled: false } : s));
    return false; // still show + speak the message
  };

  const unlocked = async () => {
    setPin('');
    speak('Unlocked.', { importance: 'key', interrupt: true });
    await boot();
  };

  const withPin = async () => {
    const st = await run(() => getVault().unlockWithPin(pin), { onError });
    if (st?.unlocked) await unlocked();
    else setPin('');
  };

  const withDevice = async () => {
    const st = await run(() => getVault().unlockWithDevice(), { onError });
    if (st?.unlocked) await unlocked();
  };

  if (mode === 'recover') return <RecoverForm onBack={() => { setError(null); setMode('pin'); }} onDone={unlocked} />;

  return (
    <>
      <ScreenHeading speakAs="Sightline is locked. Enter your PIN to unlock.">Unlock Sightline</ScreenHeading>
      {status?.deviceUnlockEnabled && (
        <div className="actions">
          <Button variant="primary" onClick={() => void withDevice()} busy={busy} disabled={wait > 0}>
            Unlock with this device
          </Button>
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void withPin();
        }}
      >
        <TextField
          label="Your PIN or passphrase"
          type={show ? 'text' : 'password'}
          value={pin}
          onChange={(e) => setPin(e.target.value)}
          autoComplete="current-password"
          autoFocus={false}
          disabled={wait > 0}
        />
        <Checkbox label="Show what I type" checked={show} onChange={(e) => setShow(e.target.checked)} />
        <ErrorMessage error={error} />
        {wait > 0 && (
          <p role="timer" aria-live="off" className="lead">
            You can try again in {plural(wait, 'second')}.
          </p>
        )}
        <div className="actions">
          <Button type="submit" variant={status?.deviceUnlockEnabled ? 'secondary' : 'primary'} busy={busy} disabled={!pin || wait > 0}>
            Unlock
          </Button>
          <Button variant="quiet" onClick={() => { setError(null); setMode('recover'); }}>
            I forgot my PIN
          </Button>
        </div>
      </form>
    </>
  );
}

function RecoverForm({ onBack, onDone }: { onBack(): void; onDone(): Promise<void> }) {
  const { speak } = useNarrator();
  const { run, busy, error } = useVaultAction();
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [mismatch, setMismatch] = useState<string | null>(null);

  const submit = async () => {
    if (pin !== pin2) {
      setMismatch("The two PINs don't match.");
      speak("The two PINs don't match.", { interrupt: true });
      return;
    }
    setMismatch(null);
    const st = await run(() => getVault().recoverWithCode({ recoveryCode: code, newPin: pin }));
    if (st?.unlocked) {
      speak('Your new PIN is set.', { importance: 'key' });
      await onDone();
    }
  };

  return (
    <>
      <ScreenHeading speakAs="Recover with your recovery code. Type the code you saved when you set up Sightline, then choose a new PIN.">
        Use your recovery code
      </ScreenHeading>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <TextField
          label="Recovery code"
          hint="Five groups of five letters and numbers. Dashes and spaces are optional."
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          autoComplete="off"
          spellCheck={false}
          required
        />
        <TextField label="New PIN or passphrase" hint="At least 6 characters." type="password" value={pin} onChange={(e) => setPin(e.target.value)} autoComplete="new-password" required />
        <TextField label="Type the new PIN again" type="password" value={pin2} onChange={(e) => setPin2(e.target.value)} autoComplete="new-password" required error={mismatch} />
        <ErrorMessage error={error} />
        <div className="actions">
          <Button type="submit" variant="primary" busy={busy} disabled={!code || !pin || !pin2}>
            Set new PIN and unlock
          </Button>
          <Button onClick={onBack}>Back</Button>
        </div>
      </form>
    </>
  );
}
