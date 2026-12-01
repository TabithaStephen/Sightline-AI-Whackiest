import { useCallback, useEffect, useState, type MouseEvent } from 'react';
import type { FillRecord, FillStatus } from '@sightline/vault/contracts';
import { getSession, getVault } from '../bridge/vault';
import { useApp, useVaultAction } from '../hooks/app';
import { useNarrator } from '../hooks/narrator';
import { Button, ErrorMessage, Notice, ScreenHeading } from '../components/ui';
import { listJoin, naturalDate, plural, speakValue } from '../lib/format';
import { methodFrom } from '../lib/approvalMethod';

const STATUS: Record<FillStatus, { text: string; badge: string }> = {
  verified: { text: 'Filled and confirmed', badge: 'badge-ok' },
  revealed: { text: 'Filling…', badge: 'badge-warn' },
  rejected: { text: 'Not accepted by the website', badge: 'badge-bad' },
  undone: { text: 'Undone', badge: 'badge-warn' },
};

export function SummaryScreen() {
  const { summarySessionId: sessionId, navigate, setForm, form } = useApp();
  const { speak } = useNarrator();
  const { run, busy, error } = useVaultAction();
  const [records, setRecords] = useState<FillRecord[] | null>(null);
  const [finalApproved, setFinalApproved] = useState(false);
  const session = getSession();

  const load = useCallback(async () => {
    if (!sessionId) return null;
    const r = await run(() => getVault().sessionSummary(sessionId));
    if (r) setRecords(r);
    return r ?? null;
  }, [sessionId, run]);

  useEffect(() => {
    void (async () => {
      const r = await load();
      if (!r) return;
      const ok = r.filter((x) => x.status === 'verified');
      const bad = r.filter((x) => x.status === 'rejected');
      speak(
        [
          `Here is what I entered. ${plural(ok.length, 'field')} filled and confirmed${ok.length ? `: ${listJoin(ok.map((x) => x.label.toLowerCase()))}` : ''}.`,
          bad.length ? `The website did not accept ${listJoin(bad.map((x) => x.label.toLowerCase()))}.` : '',
          'Check the page, then press Submit yourself when you are ready.',
        ].filter(Boolean).join(' '),
        { importance: 'key' },
      );
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!sessionId) {
    return (
      <>
        <ScreenHeading>Summary</ScreenHeading>
        <p>Nothing has been filled yet.</p>
        <Button onClick={() => navigate('fill')}>Back to the form</Button>
      </>
    );
  }

  const undo = async (rec: FillRecord) => {
    if (!session) return;
    const res = await run(() => session.undoFill({ sessionId, fillId: rec.id }));
    if (!res) return;
    speak(res.restored ? `Undid ${rec.label.toLowerCase()}. The field is back to how it was.` : res.error ?? 'I could not undo that.', { importance: 'key', interrupt: true });
    await load();
  };

  const approveFinal = async (e: MouseEvent) => {
    const a = await run(() => getVault().recordApproval({ sessionId, kind: 'final_action', decision: 'approved', method: methodFrom(e) }));
    if (!a) return;
    setFinalApproved(true);
    speak("OK. Press the Submit or Pay button on the page yourself. I won't press it for you.", { importance: 'key', interrupt: true });
  };

  const finish = async () => {
    if (session) await run(() => session.endSession({ sessionId, completed: true }));
    if (form?.sessionId === sessionId) setForm(null);
    speak('Done with this page.', { importance: 'detail' });
    navigate('fill');
  };

  return (
    <>
      <ScreenHeading>What Sightline entered</ScreenHeading>
      <ErrorMessage error={error} />
      {records === null && !error && <p role="status">Loading…</p>}
      {records && records.length === 0 && <p>Nothing was filled on this page.</p>}
      {records && records.length > 0 && (
        <ul className="rows">
          {records.map((r) => (
            <li key={r.id} className="row">
              <div>
                <div className="row-label">
                  {r.label}
                  <span className={`badge ${STATUS[r.status].badge}`}>{STATUS[r.status].text}</span>
                  {r.sensitivity === 'sensitive' && <span className="badge badge-sensitive">Sensitive</span>}
                </div>
                <div className="row-value">
                  <span aria-hidden={r.sensitivity === 'sensitive' || undefined}>{r.display ? naturalDate(r.display) : '—'}</span>
                  {r.sensitivity === 'sensitive' && r.display && <span className="visually-hidden">{speakValue(r.display, undefined, true)}</span>}
                </div>
                {r.pageLabel && <p className="muted">On the page: “{r.pageLabel.replace(/\*$/, '')}”</p>}
                {r.error && <p className="field-error">{r.error}</p>}
              </div>
              {r.status !== 'undone' && session && (
                <div className="row-actions">
                  <Button onClick={() => void undo(r)} busy={busy} aria-label={`Undo ${r.label}`}>
                    Undo
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <section aria-labelledby="final-h" className="card" style={{ marginTop: '1.5rem' }}>
        <h2 id="final-h">Final step</h2>
        <p>Sightline fills fields. It never submits, pays or confirms for you.</p>
        {finalApproved ? (
          <Notice tone="success">You're ready. Press Submit or Pay on the page when you want to go ahead.</Notice>
        ) : (
          <div className="actions">
            <Button variant="primary" busy={busy} onClick={(e) => void approveFinal(e)}>
              I've checked it. I'll press Submit myself
            </Button>
            <Button onClick={() => navigate('fill')}>Back to the form</Button>
          </div>
        )}
        <div className="actions">
          <Button variant="quiet" onClick={() => void finish()}>
            I'm done with this page
          </Button>
        </div>
      </section>
    </>
  );
}
