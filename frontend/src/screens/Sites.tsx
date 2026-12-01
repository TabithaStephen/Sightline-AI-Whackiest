import { useCallback, useEffect, useState } from 'react';
import type { ApprovedSite, SiteCheck } from '@sightline/vault/contracts';
import { getVault } from '../bridge/vault';
import { useApp, useVaultAction } from '../hooks/app';
import { useNarrator } from '../hooks/narrator';
import { Button, Checkbox, ConfirmDialog, ErrorMessage, Notice, ScreenHeading, TextField } from '../components/ui';
import { relativeTime } from '../lib/format';

export function SitesScreen() {
  const { profileId } = useApp();
  const { speak } = useNarrator();
  const { run, busy, error } = useVaultAction();
  const [sites, setSites] = useState<ApprovedSite[] | null>(null);
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [subdomains, setSubdomains] = useState(false);
  const [check, setCheck] = useState<SiteCheck | null>(null);
  const [revoking, setRevoking] = useState<ApprovedSite | null>(null);

  const load = useCallback(async () => {
    if (!profileId) return;
    const s = await run(() => getVault().listSites(profileId));
    if (s) setSites(s.filter((x) => !x.revokedAt));
  }, [profileId, run]);

  useEffect(() => {
    void load();
  }, [load]);

  const normalised = () => (/^[a-z]+:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`);

  const doCheck = async () => {
    if (!profileId || !url.trim()) return;
    const c = await run(() => getVault().checkSite({ profileId, url: normalised() }));
    if (c) {
      setCheck(c);
      speak(c.explanation, { importance: 'key', interrupt: true });
    }
  };

  const approve = async () => {
    if (!profileId || !url.trim()) return;
    const s = await run(() =>
      getVault().approveSite({ profileId, url: normalised(), includeSubdomains: subdomains, displayName: name.trim() || undefined }),
    );
    if (!s) return;
    speak(`Approved ${s.displayName ?? s.host}. Sightline can now fill forms there when you say yes.`, { importance: 'key', interrupt: true });
    setUrl('');
    setName('');
    setSubdomains(false);
    setCheck(null);
    await load();
  };

  const revoke = async () => {
    const s = revoking;
    setRevoking(null);
    if (!s) return;
    const ok = await run(async () => {
      await getVault().revokeSite(s.id);
      return true;
    });
    if (ok) {
      speak(`Removed ${s.displayName ?? s.host}. Sightline will no longer fill there.`, { importance: 'key', interrupt: true });
      await load();
    }
  };

  return (
    <>
      <ScreenHeading speakAs={sites ? `Approved websites. ${sites.length} approved.` : 'Approved websites.'}>Approved websites</ScreenHeading>
      <p className="lead">Sightline only fills forms on websites in this list, and checks the address every time.</p>
      <ErrorMessage error={error} />

      {sites === null && !error && <p role="status">Loading…</p>}
      {sites?.length === 0 && <p>No websites approved yet.</p>}
      {sites && sites.length > 0 && (
        <ul className="rows">
          {sites.map((s) => (
            <li key={s.id} className="row">
              <div>
                <div className="row-label">{s.displayName ?? s.host}</div>
                <div className="row-value">
                  {s.host}
                  {s.includeSubdomains && ' and its subdomains'}
                </div>
                <p className="muted">
                  Approved {relativeTime(s.approvedAt)}
                  {s.lastUsedAt ? ` · last used ${relativeTime(s.lastUsedAt)}` : ''}
                </p>
              </div>
              <div className="row-actions">
                <Button variant="danger" onClick={() => setRevoking(s)} aria-label={`Remove ${s.displayName ?? s.host}`}>
                  Remove
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <h2>Approve a website</h2>
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          void approve();
        }}
      >
        <TextField
          label="Website address"
          hint="For example www.airline.com. Only secure (https) websites can be approved."
          type="url"
          inputMode="url"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            setCheck(null);
          }}
          autoComplete="off"
          spellCheck={false}
          required
        />
        <TextField label="Name (optional)" hint="A friendly name, like My airline." value={name} onChange={(e) => setName(e.target.value)} />
        <Checkbox label="Also approve its subdomains" hint="For example book.airline.com as well as www.airline.com." checked={subdomains} onChange={(e) => setSubdomains(e.target.checked)} />
        {check && (
          <Notice tone={check.status === 'approved' ? 'success' : check.status === 'unknown' ? 'info' : 'warning'}>
            {check.explanation}
            {check.resembles ? ` It looks like ${check.resembles}.` : ''}
          </Notice>
        )}
        <div className="actions">
          <Button onClick={() => void doCheck()} disabled={!url.trim()} busy={busy}>
            Check this address
          </Button>
          <Button type="submit" variant="primary" disabled={!url.trim() || check?.status === 'lookalike'} busy={busy}>
            Approve
          </Button>
        </div>
      </form>

      <ConfirmDialog
        open={!!revoking}
        title={`Remove ${revoking?.displayName ?? revoking?.host ?? 'this website'}?`}
        confirmLabel="Remove"
        danger
        onConfirm={() => void revoke()}
        onCancel={() => setRevoking(null)}
      >
        <p>Sightline will stop filling on {revoking?.host} straight away, even on a page that is open now.</p>
      </ConfirmDialog>
    </>
  );
}
