import { useCallback, useEffect, useMemo, useState, type MouseEvent } from 'react';
import type { CatalogEntry, FillPreviewItem } from '@sightline/vault/contracts';
import type { ApprovedFillInstruction, ExecutionReport, FormDetectedPayload, PageFieldMatch } from '../bridge/types';
import { getSession, getVault } from '../bridge/vault';
import { useApp, useVaultAction } from '../hooks/app';
import { useNarrator } from '../hooks/narrator';
import { FieldEditor } from '../components/FieldEditor';
import { Button, Checkbox, ErrorMessage, Notice, ScreenHeading } from '../components/ui';
import { listJoin, plural, showValue, speakValue } from '../lib/format';
import { methodFrom } from '../lib/approvalMethod';

export function FillScreen() {
  const { form } = useApp();
  if (!form) return <NoForm />;
  if (form.status === 'blocked' || !form.sessionId) return <BlockedSite form={form} />;
  return <ActiveForm key={form.sessionId} form={form as FormDetectedPayload & { sessionId: string }} />;
}

function NoForm() {
  const bridge = getSession();
  const demo = import.meta.env.DEV ? (window as unknown as { sightlineDemoForm?: () => void }).sightlineDemoForm : undefined;
  return (
    <>
      <ScreenHeading speakAs="No form on this page yet.">Fill this page</ScreenHeading>
      <p className="lead">When you open a page with a form, Sightline will tell you what it asks for and what it can fill from your details.</p>
      {!bridge && <Notice tone="warning">Sightline isn't connected to your browser yet, so it can't see the page.</Notice>}
      {bridge && (
        <div className="actions">
          <Button onClick={() => void bridge.rescan().catch(() => undefined)}>Look at this page again</Button>
        </div>
      )}
      {demo && (
        <div className="actions">
          <Button variant="quiet" onClick={demo}>
            Developer: simulate the flight passenger form
          </Button>
        </div>
      )}
    </>
  );
}

function BlockedSite({ form }: { form: FormDetectedPayload }) {
  const { profileId } = useApp();
  const { speak } = useNarrator();
  const { run, busy, error } = useVaultAction();
  const { site } = form;
  const [approved, setApproved] = useState(false);

  const approve = async () => {
    if (!profileId) return;
    const s = await run(() => getVault().approveSite({ profileId, url: site.origin || form.url, displayName: form.pageTitle ?? undefined }));
    if (!s) return;
    setApproved(true);
    speak(`Approved ${s.host}. Let me look at the page again.`, { importance: 'key', interrupt: true });
    await getSession()?.rescan().catch(() => undefined);
  };

  const heading =
    site.status === 'lookalike' ? 'Warning: this may be a fake website'
    : site.status === 'insecure' ? 'This website is not secure'
    : site.status === 'revoked' ? 'You turned off filling here'
    : 'This website is not approved';

  return (
    <>
      <ScreenHeading>{heading}</ScreenHeading>
      <div className={`notice ${site.status === 'lookalike' || site.status === 'insecure' ? 'notice-error' : 'notice-warning'}`} role="alert">
        <div>
          <p className="lead">{site.explanation}</p>
          {site.resembles && (
            <p>
              It looks like <strong>{site.resembles}</strong>, but the address is <strong>{site.host}</strong>.
            </p>
          )}
        </div>
      </div>
      <p>Sightline will not fill anything on this page.</p>
      <ErrorMessage error={error} />
      {(site.status === 'unknown' || site.status === 'revoked') && !approved && (
        <div className="card">
          <h2>Do you trust {site.host}?</h2>
          <p>Only approve websites you meant to visit. You can remove it later under Approved websites.</p>
          <div className="actions">
            <Button variant="primary" busy={busy} onClick={() => void approve()}>
              Approve {site.host}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

interface Results {
  filled: Set<string>;
  failed: Map<string, string>;
}

function ActiveForm({ form }: { form: FormDetectedPayload & { sessionId: string } }) {
  const { navigate, setSummarySessionId, profileId } = useApp();
  const { speak } = useNarrator();
  const { run, busy, error } = useVaultAction();
  const session = getSession();
  const [fields, setFields] = useState<PageFieldMatch[]>(form.fields);
  const [preview, setPreview] = useState<FillPreviewItem[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [declined, setDeclined] = useState<Set<string>>(new Set());
  const [results, setResults] = useState<Results>({ filled: new Set(), failed: new Map() });
  const [lastReport, setLastReport] = useState<string | null>(null);
  const [asking, setAsking] = useState<PageFieldMatch | null>(null);
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);

  const fillable = useMemo(() => fields.filter((f) => f.fieldKey && f.hasValue && f.sensitivity !== 'blocked'), [fields]);
  const missing = useMemo(() => fields.filter((f) => f.sensitivity !== 'blocked' && (!f.fieldKey || !f.hasValue)), [fields]);
  const blocked = useMemo(() => fields.filter((f) => f.sensitivity === 'blocked'), [fields]);
  const keys = useMemo(() => [...new Set(fillable.map((f) => f.fieldKey!))], [fillable]);

  const loadPreview = useCallback(async () => {
    if (!keys.length) {
      setPreview([]);
      return [];
    }
    const items = await run(() => getVault().previewFill({ sessionId: form.sessionId, fieldKeys: keys }));
    if (items) setPreview(items);
    return items ?? null;
  }, [keys, form.sessionId, run]);

  // First look: preview + "I can fill 6 of 8…" (concept §9 example response).
  useEffect(() => {
    void (async () => {
      const cat = await run(() => getVault().getCatalog());
      if (cat) setCatalog(cat);
      const items = await loadPreview();
      if (!items) return;
      const std = items.filter((i) => i.hasValue && !i.requiresSeparateApproval);
      const sens = items.filter((i) => i.hasValue && i.requiresSeparateApproval);
      setSelected(new Set(std.map((i) => i.key)));
      const total = form.fields.length;
      const parts = [
        `I can fill ${items.filter((i) => i.hasValue).length} of ${plural(total, 'field')} from your profile${std.length ? `: ${listJoin(std.map((i) => i.label.toLowerCase()))}` : ''}.`,
        ...sens.map((i) => `Your ${i.label.toLowerCase()} is sensitive, so I will ask you before entering it.`),
        missing.length ? `${listJoin(missing.map((m) => (m.pageLabel ?? 'One field').replace(/\*$/, '')))} ${missing.length === 1 ? 'is' : 'are'} not in your profile yet.` : '',
        blocked.length ? `You'll enter ${listJoin(blocked.map((b) => (b.pageLabel ?? 'some fields').toLowerCase().replace(/\*$/, '')))} yourself.` : '',
      ];
      speak(parts.filter(Boolean).join(' '), { importance: 'key' });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refsFor = (key: string) => fields.filter((f) => f.fieldKey === key);

  const applyReport = (report: ExecutionReport) => {
    setResults((r) => {
      const filled = new Set(r.filled);
      const failed = new Map(r.failed);
      report.filled.forEach((f) => { filled.add(f.fieldKey); failed.delete(f.fieldKey); });
      report.failed.forEach((f) => failed.set(f.fieldKey, f.error));
      report.refused.forEach((f) => failed.set(f.fieldKey, f.reason));
      return { filled, failed };
    });
    setLastReport(report.narration);
    speak(report.narration, { importance: 'key' });
  };

  const execute = async (approvalId: string, fieldKeys: string[]) => {
    if (!session) return;
    const instructions: ApprovedFillInstruction[] = fieldKeys.flatMap((key) =>
      refsFor(key).map((f) => ({ approvalId, fieldKey: key, pageFieldRef: f.pageFieldRef, pageLabel: f.pageLabel ?? undefined })),
    );
    const report = await run(() => session.executeApprovedFills({ sessionId: form.sessionId, instructions }));
    if (report) applyReport(report);
  };

  /** One fill_batch approval for all the selected standard fields. */
  const approveBatch = async (e: MouseEvent) => {
    const fieldKeys = [...selected].filter((k) => !results.filled.has(k));
    if (!fieldKeys.length) return;
    const vault = getVault();
    const approval = await run(() =>
      vault.recordApproval({ sessionId: form.sessionId, kind: 'fill_batch', fieldKeys, decision: 'approved', method: methodFrom(e) }),
    );
    if (!approval) return;
    speak(`Filling ${plural(fieldKeys.length, 'detail')}.`, { importance: 'key', interrupt: true });
    await execute(approval.id, fieldKeys);
  };

  /** One single-use sensitive_field approval per sensitive detail, used right away (60 s expiry). */
  const decideSensitive = async (item: FillPreviewItem, decision: 'approved' | 'denied', e: MouseEvent) => {
    const approval = await run(() =>
      getVault().recordApproval({ sessionId: form.sessionId, kind: 'sensitive_field', fieldKeys: [item.key], decision, method: methodFrom(e) }),
    );
    if (!approval) return;
    if (decision === 'denied') {
      setDeclined((d) => new Set(d).add(item.key));
      speak(`OK. I won't enter your ${item.label.toLowerCase()}.`, { importance: 'key', interrupt: true });
      return;
    }
    speak(`Entering your ${item.label.toLowerCase()}.`, { importance: 'key', interrupt: true });
    await execute(approval.id, [item.key]);
  };

  /** Missing detail: record a save_detail approval, save to the profile, then offer it for filling. */
  const onMissingSaved = async (field: PageFieldMatch, key: string) => {
    setFields((fs) => fs.map((f) => (f.pageFieldRef === field.pageFieldRef || f.fieldKey === key ? { ...f, fieldKey: key, hasValue: true } : f)));
    setAsking(null);
  };

  // Re-preview whenever the fillable set changes (e.g. after a missing detail was saved).
  useEffect(() => {
    if (preview === null) return;
    void (async () => {
      const items = await loadPreview();
      if (!items) return;
      setSelected((s) => {
        const n = new Set(s);
        items.filter((i) => i.hasValue && !i.requiresSeparateApproval && !preview.some((p) => p.key === i.key && p.hasValue)).forEach((i) => n.add(i.key));
        return n;
      });
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys.join('|')]);

  const std = (preview ?? []).filter((i) => i.hasValue && !i.requiresSeparateApproval);
  const sens = (preview ?? []).filter((i) => i.hasValue && i.requiresSeparateApproval);
  const pendingBatch = [...selected].filter((k) => !results.filled.has(k) && std.some((s) => s.key === k));
  const anyFilled = results.filled.size > 0 || results.failed.size > 0;

  const pageLabelFor = (key: string) => refsFor(key)[0]?.pageLabel?.replace(/\*$/, '') ?? null;

  return (
    <>
      <ScreenHeading>{form.pageTitle ?? 'Fill this page'}</ScreenHeading>
      <p className="lead">
        {form.site.host} · {plural(form.fields.length, 'field')}
      </p>
      {!session && <Notice tone="warning">Sightline can't reach your browser, so filling is paused.</Notice>}
      <ErrorMessage error={error} />
      {lastReport && <Notice tone={results.failed.size ? 'warning' : 'success'}>{lastReport}</Notice>}
      {preview === null && !error && <p role="status">Checking your details…</p>}

      {std.length > 0 && (
        <section aria-labelledby="ready-h">
          <h2 id="ready-h">Ready to fill ({std.length})</h2>
          <p className="muted">Untick anything you don't want filled. Nothing is entered until you press Fill.</p>
          <fieldset>
            <legend>Details to fill</legend>
            {std.map((i) => {
              const done = results.filled.has(i.key);
              const failed = results.failed.get(i.key);
              const page = pageLabelFor(i.key);
              return (
                <Checkbox
                  key={i.key}
                  checked={selected.has(i.key) || done}
                  disabled={done}
                  onChange={(e) =>
                    setSelected((s) => {
                      const n = new Set(s);
                      if (e.target.checked) n.add(i.key);
                      else n.delete(i.key);
                      return n;
                    })
                  }
                  label={
                    <>
                      {i.label}: <span className="row-value">{showValue(i.display, catalog.find((c) => c.key === i.key)?.format)}</span>
                      {done && <span className="badge badge-ok">Filled</span>}
                      {failed && <span className="badge badge-bad">Not accepted</span>}
                    </>
                  }
                  hint={[page && page !== i.label ? `On the page: “${page}”` : null, failed].filter(Boolean).join('. ') || undefined}
                />
              );
            })}
          </fieldset>
          <div className="actions">
            <Button variant="primary" busy={busy} disabled={!pendingBatch.length || !session} onClick={(e) => void approveBatch(e)}>
              {pendingBatch.length ? `Fill ${plural(pendingBatch.length, 'detail')}` : 'All selected details filled'}
            </Button>
            <Button
              variant="quiet"
              onClick={() =>
                speak(
                  std.map((i) => `${i.label}: ${speakValue(i.display, catalog.find((c) => c.key === i.key)?.format)}`).join('. ') + '.',
                  { force: true, interrupt: true },
                )
              }
            >
              Read the list aloud
            </Button>
          </div>
        </section>
      )}

      {sens.length > 0 && (
        <section aria-labelledby="sens-h">
          <h2 id="sens-h">Sensitive details — I'll ask each time</h2>
          <ul className="rows">
            {sens.map((i) => {
              const done = results.filled.has(i.key);
              const failed = results.failed.get(i.key);
              const no = declined.has(i.key);
              return (
                <li key={i.key} className="row">
                  <div>
                    <div className="row-label">
                      {i.label}
                      <span className="badge badge-sensitive">Sensitive</span>
                      {done && <span className="badge badge-ok">Filled</span>}
                      {no && <span className="badge badge-warn">Skipped</span>}
                    </div>
                    <div className="row-value">
                      <span aria-hidden="true">{i.display}</span>
                      <span className="visually-hidden">{speakValue(i.display, undefined, true)}</span>
                    </div>
                    {failed && <p className="field-error">{failed}</p>}
                  </div>
                  {!done && (
                    <div className="row-actions">
                      <Button variant="primary" busy={busy} disabled={!session} onClick={(e) => void decideSensitive(i, 'approved', e)}>
                        Enter my {i.label.toLowerCase()}
                      </Button>
                      {!no && (
                        <Button onClick={(e) => void decideSensitive(i, 'denied', e)}>Don't enter it</Button>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {missing.length > 0 && (
        <section aria-labelledby="missing-h">
          <h2 id="missing-h">Not in your profile yet ({missing.length})</h2>
          {asking ? (
            <MissingPrompt
              field={asking}
              catalog={catalog}
              sessionId={form.sessionId}
              profileId={profileId}
              onSaved={(key) => void onMissingSaved(asking, key)}
              onCancel={() => setAsking(null)}
            />
          ) : (
            <ul className="rows">
              {missing.map((f) => (
                <li key={f.pageFieldRef} className="row">
                  <div>
                    <div className="row-label">
                      {(f.pageLabel ?? 'Unlabelled field').replace(/\*$/, '')}
                      {f.required && <span className="badge badge-warn">Required</span>}
                    </div>
                    <p className="muted">{f.explanation}</p>
                  </div>
                  <div className="row-actions">
                    <Button onClick={() => setAsking(f)}>Tell Sightline now</Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {blocked.length > 0 && (
        <section aria-labelledby="blocked-h">
          <h2 id="blocked-h">You'll enter these yourself</h2>
          <p className="muted">Sightline never stores or fills passwords, card details or one-time codes.</p>
          <ul className="rows">
            {blocked.map((f) => (
              <li key={f.pageFieldRef} className="row">
                <div>
                  <div className="row-label">{(f.pageLabel ?? 'Field').replace(/\*$/, '')}</div>
                  <p className="muted">{f.explanation}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {anyFilled && (
        <div className="actions">
          <Button
            variant="primary"
            onClick={() => {
              setSummarySessionId(form.sessionId);
              navigate('summary');
            }}
          >
            Review what was filled
          </Button>
        </div>
      )}
    </>
  );
}

function MissingPrompt({
  field,
  catalog,
  sessionId,
  profileId,
  onSaved,
  onCancel,
}: {
  field: PageFieldMatch;
  catalog: CatalogEntry[];
  sessionId: string;
  profileId: string | null;
  onSaved(key: string): void;
  onCancel(): void;
}) {
  const { speak } = useNarrator();
  const { run, busy, error } = useVaultAction();
  const [entry, setEntry] = useState<CatalogEntry | null>(() => catalog.find((c) => c.key === field.fieldKey) ?? null);
  const [agreed, setAgreed] = useState(false);
  const pageLabel = (field.pageLabel ?? 'this field').replace(/\*$/, '');

  useEffect(() => {
    speak(`The page asks for ${pageLabel}. It isn't in your profile yet. Would you like to tell me now and save it for next time?`, { importance: 'key', interrupt: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const agree = async (e: MouseEvent) => {
    if (!profileId) return;
    let target = entry;
    if (!target) {
      // No catalog key at all: create a custom detail named after the page label.
      target = (await run(() => getVault().addCustomField({ label: pageLabel.slice(0, 80) }))) ?? null;
      if (!target) return;
      setEntry(target);
    }
    const ok = await run(() =>
      getVault().recordApproval({ sessionId, kind: 'save_detail', fieldKeys: [target!.key], decision: 'approved', method: methodFrom(e) }),
    );
    if (ok) setAgreed(true);
  };

  return (
    <div className="card">
      <h3>{pageLabel}</h3>
      <p>{field.explanation}</p>
      <ErrorMessage error={error} />
      {!agreed ? (
        <>
          <p>Sightline only fills from your saved details. Save this one so I can fill it now and next time?</p>
          <div className="actions">
            <Button variant="primary" busy={busy} onClick={(e) => void agree(e)}>
              Yes, save it to my profile
            </Button>
            <Button
              onClick={() => {
                speak(`OK. You can type ${pageLabel} on the page yourself.`, { importance: 'key' });
                onCancel();
              }}
            >
              No, I'll type it on the page
            </Button>
          </div>
        </>
      ) : (
        entry && <FieldEditor entry={entry} source="form_prompt" saveLabel="Save" onSaved={() => onSaved(entry.key)} onCancel={onCancel} />
      )}
    </div>
  );
}
