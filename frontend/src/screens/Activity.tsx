import { useCallback, useEffect, useState } from 'react';
import type { ActivityEntry, ActivityStage } from '@sightline/vault/contracts';
import { getVault } from '../bridge/vault';
import { useApp, useVaultAction } from '../hooks/app';
import { useNarrator } from '../hooks/narrator';
import { Button, ConfirmDialog, ErrorMessage, ScreenHeading, SelectField } from '../components/ui';
import { relativeTime } from '../lib/format';

const PAGE = 30;
const STAGE_LABEL: Partial<Record<ActivityStage, string>> = {
  detect: 'Found', read: 'Read', match: 'Matched', missing: 'Missing', approval: 'Approval', fill: 'Filled',
  verify: 'Checked', undo: 'Undo', error: 'Problem', blocked: 'Blocked', explain: 'Explained', compare: 'Compared',
  vault: 'Profile', stop: 'Stopped', final_action: 'Final step',
};

export function ActivityScreen() {
  const { profileId } = useApp();
  const { speak, stop } = useNarrator();
  const { run, busy, error } = useVaultAction();
  const [entries, setEntries] = useState<ActivityEntry[] | null>(null);
  const [filter, setFilter] = useState<'all' | 'key'>('key');
  const [more, setMore] = useState(false);
  const [clearing, setClearing] = useState(false);

  const load = useCallback(
    async (before?: string) => {
      if (!profileId) return;
      const rows = await run(() =>
        getVault().listActivity({ profileId, importance: filter === 'key' ? 'key' : undefined, limit: PAGE, before }),
      );
      if (!rows) return;
      setEntries((e) => (before ? [...(e ?? []), ...rows] : rows));
      setMore(rows.length === PAGE);
    },
    [profileId, filter, run],
  );

  useEffect(() => {
    void load();
  }, [load]);

  /** Replay in the order things happened (list is newest first). */
  const replayAll = () => {
    if (!entries?.length) return;
    stop();
    [...entries].reverse().slice(-15).forEach((e) => speak(e.message, { force: true }));
  };

  const clear = async () => {
    setClearing(false);
    if (!profileId) return;
    const ok = await run(async () => {
      await getVault().clearActivity({ profileId });
      return true;
    });
    if (ok) {
      speak('Activity log cleared.', { importance: 'key', interrupt: true });
      await load();
    }
  };

  return (
    <>
      <ScreenHeading speakAs="Activity log.">Activity log</ScreenHeading>
      <p className="lead">Everything Sightline said and did, newest first. Kept only on this device.</p>
      <ErrorMessage error={error} />
      <SelectField
        label="Show"
        value={filter}
        onChange={(e) => setFilter(e.target.value as 'all' | 'key')}
        options={[
          { value: 'key', label: 'Key decisions only' },
          { value: 'all', label: 'Everything' },
        ]}
      />
      <div className="actions">
        <Button variant="primary" onClick={replayAll} disabled={!entries?.length}>
          Replay recent messages
        </Button>
        <Button variant="danger" onClick={() => setClearing(true)} disabled={!entries?.length}>
          Clear log
        </Button>
      </div>

      {entries === null && !error && <p role="status">Loading…</p>}
      {entries?.length === 0 && <p>Nothing here yet.</p>}
      {entries && entries.length > 0 && (
        <ol className="rows" aria-label="Activity, newest first">
          {entries.map((e) => (
            <li key={e.id} className="row">
              <div>
                <div className="row-label">
                  {STAGE_LABEL[e.stage] ?? e.stage}
                  <span className="muted"> · <time dateTime={e.ts}>{relativeTime(e.ts)}</time></span>
                </div>
                <div className="row-value">{e.message}</div>
              </div>
              <div className="row-actions">
                <Button variant="quiet" onClick={() => speak(e.message, { force: true, interrupt: true })} aria-label={`Replay: ${e.message}`}>
                  Replay
                </Button>
              </div>
            </li>
          ))}
        </ol>
      )}
      {more && (
        <div className="actions">
          <Button busy={busy} onClick={() => void load(entries?.[entries.length - 1]?.ts)}>
            Show older
          </Button>
        </div>
      )}

      <ConfirmDialog open={clearing} title="Clear the activity log?" confirmLabel="Clear log" danger onConfirm={() => void clear()} onCancel={() => setClearing(false)}>
        <p>This deletes the history of what Sightline said and did. Your saved details are not affected.</p>
      </ConfirmDialog>
    </>
  );
}
