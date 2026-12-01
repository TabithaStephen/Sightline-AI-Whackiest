import { useEffect, useRef, useState } from 'react';
import type { CatalogEntry } from '@sightline/vault/contracts';
import { getVault } from '../bridge/vault';
import { useApp, useVaultAction } from '../hooks/app';
import { useNarrator } from '../hooks/narrator';
import { FieldEditor } from '../components/FieldEditor';
import { Button, Checkbox, ErrorMessage, ScreenHeading, TextField } from '../components/ui';
import { CATEGORY_LABELS, CATEGORY_ORDER, speakRecoveryCode } from '../lib/format';

type Step = 'create' | 'recovery' | 'details' | 'done';

export function SetupScreen() {
  const [step, setStep] = useState<Step>('create');
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null);

  if (step === 'create')
    return (
      <CreateStep
        onCreated={(code) => {
          setRecoveryCode(code);
          setStep('recovery');
        }}
      />
    );
  if (step === 'recovery' && recoveryCode)
    return (
      <RecoveryStep
        code={recoveryCode}
        onDone={() => {
          setRecoveryCode(null); // shown once, never kept
          setStep('details');
        }}
      />
    );
  return <DetailsStep />;
}

function CreateStep({ onCreated }: { onCreated(recoveryCode: string): void }) {
  const { setProfileId, setSettings } = useApp();
  const { speak } = useNarrator();
  const { run, busy, error } = useVaultAction();
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [show, setShow] = useState(false);
  const [mismatch, setMismatch] = useState<string | null>(null);

  const submit = async () => {
    if (pin !== pin2) {
      const m = "The two PINs don't match. Please type them again.";
      setMismatch(m);
      speak(m, { interrupt: true });
      return;
    }
    setMismatch(null);
    const vault = getVault();
    const res = await run(() => vault.setup({ pin, profileName: name.trim() || 'Me' }));
    if (!res) return;
    setProfileId(res.profileId);
    const s = await run(() => vault.getSettings(res.profileId));
    if (s) setSettings(s);
    onCreated(res.recoveryCode);
  };

  return (
    <>
      <ScreenHeading speakAs="Welcome to Sightline. Let's set up your secure profile. First, choose a PIN.">
        Welcome to Sightline
      </ScreenHeading>
      <p className="lead">
        You'll enter your details once. Sightline keeps them encrypted on this device and fills forms only when you say yes.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <TextField label="Your name for this profile" hint="For example, your first name." value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        <TextField
          label="Choose a PIN or passphrase"
          hint="At least 6 characters. Avoid simple ones like 123456."
          type={show ? 'text' : 'password'}
          value={pin}
          onChange={(e) => setPin(e.target.value)}
          autoComplete="new-password"
          required
          minLength={6}
        />
        <TextField
          label="Type the PIN again"
          type={show ? 'text' : 'password'}
          value={pin2}
          onChange={(e) => setPin2(e.target.value)}
          autoComplete="new-password"
          required
          error={mismatch}
        />
        <Checkbox label="Show what I type" checked={show} onChange={(e) => setShow(e.target.checked)} />
        <ErrorMessage error={error} />
        <div className="actions">
          <Button type="submit" variant="primary" busy={busy} disabled={pin.length < 6 || !pin2}>
            Create my profile
          </Button>
        </div>
      </form>
    </>
  );
}

function RecoveryStep({ code, onDone }: { code: string; onDone(): void }) {
  const { speak } = useNarrator();
  const [saved, setSaved] = useState(false);
  const spoken = `Your recovery code has ${code.split('-').length} groups. ${speakRecoveryCode(code)}`;
  const once = useRef(false);

  useEffect(() => {
    if (once.current) return;
    once.current = true;
    // Read aloud regardless of narration level: this is the only time it is shown.
    speak(
      `Your profile is ready. Here is your recovery code. You need it if you forget your PIN. I will only show it this once. Please write it down or save it somewhere safe. ${spoken}`,
      { force: true, interrupt: true },
    );
  }, [speak, spoken]);

  return (
    <>
      <ScreenHeading>Save your recovery code</ScreenHeading>
      <div className="notice notice-warning" role="note">
        This is the only time Sightline shows this code. If you forget your PIN, it is the only way back into your profile.
      </div>
      <p className="visually-hidden">Recovery code, group by group: {speakRecoveryCode(code)}</p>
      <div className="recovery-code" aria-hidden="true">
        {code.split('-').map((g, i) => (
          <span key={i}>{g}</span>
        ))}
      </div>
      <div className="actions">
        <Button onClick={() => speak(spoken, { force: true, interrupt: true })}>Read it again</Button>
      </div>
      <Checkbox
        label="I have written down or saved my recovery code"
        checked={saved}
        onChange={(e) => setSaved(e.target.checked)}
      />
      <div className="actions">
        <Button variant="primary" disabled={!saved} onClick={onDone}>
          Continue
        </Button>
      </div>
    </>
  );
}

/** Guided entry, one detail at a time, so it works well by voice and keyboard. */
function DetailsStep() {
  const { navigate } = useApp();
  const { speak } = useNarrator();
  const { run, error } = useVaultAction();
  const [entries, setEntries] = useState<CatalogEntry[] | null>(null);
  const [i, setI] = useState(0);
  const [savedCount, setSavedCount] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    void run(async () => {
      const cat = await getVault().getCatalog();
      const order = (c: CatalogEntry) => CATEGORY_ORDER.indexOf(c.category as (typeof CATEGORY_ORDER)[number]);
      setEntries(cat.filter((c) => !c.neverStore && c.category !== 'blocked' && c.category !== 'custom').sort((a, b) => order(a) - order(b)));
    });
  }, [run]);

  const current = entries?.[i];

  useEffect(() => {
    if (!current || !entries) return;
    headingRef.current?.focus();
    speak(`Question ${i + 1} of ${entries.length}. ${current.label}.${current.sensitivity === 'sensitive' ? ' This is sensitive. I will always ask before using it.' : ''}`, { importance: 'key', interrupt: true });
  }, [current, entries, i, speak]);

  const finish = () => {
    speak(`All set. You saved ${savedCount} details. You can add or change them any time under My details.`, { importance: 'key', interrupt: true });
    navigate('fill');
  };

  if (!entries) {
    return (
      <>
        <ScreenHeading>Add your details</ScreenHeading>
        <ErrorMessage error={error} />
        {!error && <p role="status">Loading…</p>}
      </>
    );
  }

  if (!current) {
    return (
      <>
        <ScreenHeading>You're all set</ScreenHeading>
        <p className="lead">You saved {savedCount} details.</p>
        <Button variant="primary" onClick={finish}>Start using Sightline</Button>
      </>
    );
  }

  const next = () => setI((n) => n + 1);

  return (
    <>
      <h1 className="screen-title" tabIndex={-1} ref={headingRef}>
        Add your details
        <span className="hint">
          Question {i + 1} of {entries.length} · {CATEGORY_LABELS[current.category] ?? current.category}
        </span>
      </h1>
      <p>Type your answer or press “Say it” and speak. You can skip anything and add it later.</p>
      <FieldEditor
        key={current.key}
        entry={current}
        source="setup"
        saveLabel="Save and next"
        onSaved={() => {
          setSavedCount((n) => n + 1);
          next();
        }}
      />
      <div className="actions">
        <Button onClick={next}>Skip this one</Button>
        {i > 0 && <Button onClick={() => setI((n) => n - 1)}>Previous question</Button>}
        <Button variant="quiet" onClick={finish}>
          Finish for now
        </Button>
      </div>
    </>
  );
}
