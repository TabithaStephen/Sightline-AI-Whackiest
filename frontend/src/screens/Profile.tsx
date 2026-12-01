import { useCallback, useEffect, useRef, useState } from 'react';
import type { CatalogEntry, DisplayField } from '@sightline/vault/contracts';
import { getVault } from '../bridge/vault';
import { useApp, useVaultAction } from '../hooks/app';
import { useNarrator } from '../hooks/narrator';
import { FieldEditor } from '../components/FieldEditor';
import { Button, ConfirmDialog, ErrorMessage, ScreenHeading, SelectField, TextField } from '../components/ui';
import { CATEGORY_LABELS, CATEGORY_ORDER, showValue, speakValue } from '../lib/format';

const REVEAL_MS = 30_000;

export function ProfileScreen() {
  const { profileId } = useApp();
  const { speak } = useNarrator();
  const { run, busy, error } = useVaultAction();
  const [fields, setFields] = useState<DisplayField[] | null>(null);
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState<DisplayField | null>(null);
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const timers = useRef<Record<string, number>>({});

  const load = useCallback(async () => {
    if (!profileId) return;
    const [f, c] = await Promise.all([run(() => getVault().listFields(profileId)), run(() => getVault().getCatalog())]);
    if (f) setFields(f);
    if (c) setCatalog(c);
  }, [profileId, run]);

  useEffect(() => {
    void load();
    const t = timers.current;
    return () => Object.values(t).forEach((id) => window.clearTimeout(id));
  }, [load]);

  const hide = (key: string) => {
    window.clearTimeout(timers.current[key]);
    setRevealed((r) => {
      const { [key]: _drop, ...rest } = r;
      void _drop;
      return rest;
    });
  };

  const reveal = async (f: DisplayField) => {
    if (!profileId) return;
    const v = await run(() => getVault().revealField({ profileId, key: f.key }));
    if (v == null) return;
    setRevealed((r) => ({ ...r, [f.key]: v }));
    window.clearTimeout(timers.current[f.key]);
    timers.current[f.key] = window.setTimeout(() => hide(f.key), REVEAL_MS);
    speak(`Showing your ${f.label.toLowerCase()} on screen for 30 seconds. Press Read aloud to hear it.`, { importance: 'key', interrupt: true });
  };

  const confirmDelete = async () => {
    if (!profileId || !deleting) return;
    const f = deleting;
    setDeleting(null);
    const ok = await run(async () => {
      await getVault().deleteField({ profileId, key: f.key });
      return true;
    });
    if (ok) {
      speak(`Deleted your ${f.label.toLowerCase()}.`, { importance: 'key', interrupt: true });
      await load();
    }
  };

  const grouped = CATEGORY_ORDER.map((cat) => ({ cat, items: (fields ?? []).filter((f) => f.category === cat) })).filter((g) => g.items.length);

  return (
    <>
      <ScreenHeading speakAs={fields ? `My details. ${fields.length} saved.` : 'My details.'}>My details</ScreenHeading>
      <p className="lead">Everything Sightline can fill for you. Sensitive details are hidden until you choose to show them.</p>
      <ErrorMessage error={error} />
      <div className="actions">
        <Button variant="primary" onClick={() => setAdding(true)} disabled={adding}>
          Add a detail
        </Button>
      </div>
      {adding && (
        <AddDetail
          catalog={catalog}
          existing={new Set((fields ?? []).map((f) => f.key))}
          onDone={async () => {
            setAdding(false);
            await load();
          }}
        />
      )}
      {fields === null && !error && <p role="status">Loading…</p>}
      {fields?.length === 0 && <p>No details saved yet.</p>}

      {grouped.map(({ cat, items }) => (
        <section key={cat} aria-labelledby={`cat-${cat}`}>
          <h2 id={`cat-${cat}`}>{CATEGORY_LABELS[cat]}</h2>
          <ul className="rows">
            {items.map((f) => {
              const entry = catalog.find((c) => c.key === f.key);
              const plain = revealed[f.key];
              if (editing === f.key && entry) {
                return (
                  <li key={f.key}>
                    <FieldEditor
                      entry={entry}
                      current={f}
                      initialValue={f.masked ? '' : f.display}
                      source="typed"
                      onSaved={async () => {
                        setEditing(null);
                        hide(f.key);
                        await load();
                      }}
                      onCancel={() => setEditing(null)}
                    />
                  </li>
                );
              }
              return (
                <li key={f.key} className="row">
                  <div>
                    <div className="row-label">
                      {f.label}
                      {f.sensitivity === 'sensitive' && <span className="badge badge-sensitive">Sensitive</span>}
                    </div>
                    <div className="row-value">
                      {plain != null ? (
                        <span>{showValue(plain, f.format)}</span>
                      ) : f.masked ? (
                        <>
                          <span aria-hidden="true">{f.display}</span>
                          <span className="visually-hidden">Hidden, {speakValue(f.display, f.format, true)}</span>
                        </>
                      ) : (
                        showValue(f.display, f.format)
                      )}
                    </div>
                  </div>
                  <div className="row-actions">
                    {f.masked &&
                      (plain != null ? (
                        <>
                          <Button onClick={() => speak(`${f.label}: ${f.format === 'date' ? speakValue(plain, 'date') : plain.split('').join(' ')}`, { force: true, interrupt: true })}>
                            Read aloud
                          </Button>
                          <Button onClick={() => hide(f.key)}>Hide</Button>
                        </>
                      ) : (
                        <Button onClick={() => void reveal(f)} busy={busy} aria-label={`Show ${f.label}`}>
                          Show
                        </Button>
                      ))}
                    {!f.masked && (
                      <Button variant="quiet" onClick={() => speak(`${f.label}: ${speakValue(f.display, f.format)}`, { force: true, interrupt: true })} aria-label={`Read ${f.label} aloud`}>
                        Read
                      </Button>
                    )}
                    <Button onClick={() => setEditing(f.key)} disabled={!entry} aria-label={`Change ${f.label}`}>
                      Change
                    </Button>
                    <Button variant="danger" onClick={() => setDeleting(f)} aria-label={`Delete ${f.label}`}>
                      Delete
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      <ConfirmDialog
        open={!!deleting}
        title={`Delete your ${deleting?.label.toLowerCase() ?? 'detail'}?`}
        confirmLabel="Delete"
        danger
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(null)}
      >
        <p>Sightline will forget this detail. You can add it again later.</p>
      </ConfirmDialog>
    </>
  );
}

function AddDetail({ catalog, existing, onDone }: { catalog: CatalogEntry[]; existing: Set<string>; onDone(): void }) {
  const { run, busy, error } = useVaultAction();
  const available = catalog.filter((c) => !c.neverStore && c.category !== 'blocked' && !existing.has(c.key));
  const [choice, setChoice] = useState(available[0]?.key ?? '__custom');
  const [customLabel, setCustomLabel] = useState('');
  const [entry, setEntry] = useState<CatalogEntry | null>(null);

  const next = async () => {
    if (choice !== '__custom') {
      setEntry(catalog.find((c) => c.key === choice) ?? null);
      return;
    }
    const e = await run(() => getVault().addCustomField({ label: customLabel.trim() }));
    if (e) setEntry(e);
  };

  if (entry) return <FieldEditor entry={entry} source="typed" onSaved={onDone} onCancel={onDone} />;

  return (
    <form
      className="card"
      aria-label="Add a detail"
      onSubmit={(e) => {
        e.preventDefault();
        void next();
      }}
    >
      <SelectField
        label="Which detail?"
        value={choice}
        onChange={(e) => setChoice(e.target.value)}
        options={[
          ...available.map((c) => ({ value: c.key, label: `${c.label} (${CATEGORY_LABELS[c.category] ?? c.category})` })),
          { value: '__custom', label: 'Something else…' },
        ]}
      />
      {choice === '__custom' && (
        <TextField label="Name of the detail" hint="For example, Wheelchair model." value={customLabel} onChange={(e) => setCustomLabel(e.target.value)} maxLength={80} />
      )}
      <ErrorMessage error={error} />
      <div className="actions">
        <Button type="submit" variant="primary" busy={busy} disabled={choice === '__custom' && !customLabel.trim()}>
          Next
        </Button>
        <Button onClick={onDone}>Cancel</Button>
      </div>
    </form>
  );
}
