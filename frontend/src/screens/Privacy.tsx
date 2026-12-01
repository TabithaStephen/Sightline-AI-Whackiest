import { useRef, useState } from 'react';
import { getVault } from '../bridge/vault';
import { useApp, useVaultAction } from '../hooks/app';
import { useNarrator } from '../hooks/narrator';
import { Button, ConfirmDialog, ErrorMessage, Notice, ScreenHeading, TextField } from '../components/ui';

const WIPE_PHRASE = 'DELETE EVERYTHING' as const;

export function PrivacyScreen() {
  return (
    <>
      <ScreenHeading speakAs="Backup and delete.">Backup and delete</ScreenHeading>
      <p className="lead">Your details live only on this device. Save a backup so you don't lose them, or delete everything.</p>
      <ExportBackup />
      <ImportBackup />
      <Wipe />
    </>
  );
}

function ExportBackup() {
  const { speak } = useNarrator();
  const { run, busy, error } = useVaultAction();
  const [pass, setPass] = useState('');
  const [pass2, setPass2] = useState('');
  const [mismatch, setMismatch] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async () => {
    setDone(false);
    if (pass !== pass2) {
      setMismatch("The two passphrases don't match.");
      speak("The two passphrases don't match.", { interrupt: true });
      return;
    }
    setMismatch(null);
    const json = await run(() => getVault().exportBackup(pass));
    if (!json) return;
    const blob = new Blob([json], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `sightline-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    setPass('');
    setPass2('');
    setDone(true);
    speak('Your backup file has been saved to your downloads. Keep the passphrase safe; you need it to restore.', { importance: 'key', interrupt: true });
  };

  return (
    <form
      className="card"
      aria-labelledby="export-h"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2 id="export-h">Save a backup</h2>
      <p>The backup is encrypted with a passphrase you choose. Without the passphrase, nobody can open it, including you.</p>
      <TextField label="Backup passphrase" hint="At least 8 characters." type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="new-password" required />
      <TextField label="Passphrase again" type="password" value={pass2} onChange={(e) => setPass2(e.target.value)} autoComplete="new-password" required error={mismatch} />
      <ErrorMessage error={error} />
      {done && <Notice tone="success">Backup saved to your downloads.</Notice>}
      <div className="actions">
        <Button type="submit" variant="primary" busy={busy} disabled={pass.length < 8 || !pass2}>
          Save backup file
        </Button>
      </div>
    </form>
  );
}

function ImportBackup() {
  const { boot } = useApp();
  const { speak } = useNarrator();
  const { run, busy, error, setError } = useVaultAction();
  const [file, setFile] = useState<File | null>(null);
  const [pass, setPass] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const submit = async () => {
    if (!file) return;
    const backup = await file.text().catch(() => null);
    if (backup == null) {
      setError({ code: 'BACKUP_INVALID', message: 'I could not read that file.' });
      return;
    }
    const ok = await run(async () => {
      await getVault().importBackup({ backup, passphrase: pass });
      return true;
    });
    if (ok) {
      setPass('');
      setFile(null);
      if (fileRef.current) fileRef.current.value = '';
      speak('Your backup has been restored.', { importance: 'key', interrupt: true });
      await boot();
    }
  };

  return (
    <form
      className="card"
      aria-labelledby="import-h"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2 id="import-h">Restore from a backup</h2>
      <div className="field">
        <label htmlFor="backup-file">Backup file</label>
        <input id="backup-file" ref={fileRef} type="file" accept="application/json,.json" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </div>
      <TextField label="Backup passphrase" type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="off" required />
      <ErrorMessage error={error} />
      <div className="actions">
        <Button type="submit" busy={busy} disabled={!file || !pass}>
          Restore
        </Button>
      </div>
    </form>
  );
}

function Wipe() {
  const { boot, setProfileId, setForm } = useApp();
  const { speak } = useNarrator();
  const { run, busy, error } = useVaultAction();
  const [typed, setTyped] = useState('');
  const [open, setOpen] = useState(false);
  const matches = typed.trim().toUpperCase() === WIPE_PHRASE;

  const wipe = async () => {
    setOpen(false);
    const ok = await run(async () => {
      await getVault().wipe({ confirm: WIPE_PHRASE });
      return true;
    });
    if (ok) {
      setProfileId(null);
      setForm(null);
      speak('Everything has been deleted from this device.', { importance: 'key', interrupt: true });
      await boot();
    }
  };

  return (
    <section className="card" aria-labelledby="wipe-h">
      <h2 id="wipe-h">Delete everything</h2>
      <p>
        This permanently deletes your profile, saved details, approved websites, settings and activity log from this device. It
        cannot be undone. A backup file you saved earlier is not affected.
      </p>
      <TextField label={`To confirm, type ${WIPE_PHRASE}`} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
      <ErrorMessage error={error} />
      <div className="actions">
        <Button variant="danger" disabled={!matches} busy={busy} onClick={() => setOpen(true)}>
          Delete everything
        </Button>
      </div>
      <ConfirmDialog open={open} title="Delete everything now?" confirmLabel="Yes, delete everything" danger onConfirm={() => void wipe()} onCancel={() => setOpen(false)}>
        <p>Last check: this cannot be undone.</p>
      </ConfirmDialog>
    </section>
  );
}
