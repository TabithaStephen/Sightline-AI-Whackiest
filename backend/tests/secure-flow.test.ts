import { describe, expect, it } from 'vitest';
import { FakeVault, FakeVaultError } from '../src/vault/fakeVault.js';
import { FillOrchestrator, type BrowserBridge } from '../src/vault/orchestrator.js';
import { matchPageFieldsToVault } from '../src/vault/matching.js';
import type { FormField } from '../src/schemas/field.js';
import flightForm from '../src/fixtures/flight-passenger-form.json' with { type: 'json' };

const FIELDS = flightForm.fields as FormField[];
const PROFILE_ID = 'demo-traveller';
const APPROVED_URL = 'https://demo.sightline.local/booking/passengers';

/** Records every value written to the page, so leaks are visible to the test. */
function recordingBridge(accept = true): BrowserBridge & { written: Array<{ ref: string; value: string }> } {
  const written: Array<{ ref: string; value: string }> = [];
  return {
    written,
    async fill({ pageFieldRef, value }) {
      written.push({ ref: pageFieldRef, value });
      return accept ? { accepted: true } : { accepted: false, error: 'rejected by page' };
    },
  };
}

describe('session gating', () => {
  it('blocks an unapproved site and returns no session id', () => {
    const vault = new FakeVault();
    const o = new FillOrchestrator(vault, recordingBridge());
    const out = o.startSession({ profileId: PROFILE_ID, url: 'https://sightline-demo.evil.test/x' });
    expect(out.status).toBe('blocked');
    expect(out.sessionId).toBeNull();
    expect(out.narration).toContain('do not recognise');
  });

  it('opens a session on an approved site', () => {
    const vault = new FakeVault();
    const o = new FillOrchestrator(vault, recordingBridge());
    const out = o.startSession({ profileId: PROFILE_ID, url: APPROVED_URL });
    expect(out.status).toBe('active');
    expect(out.sessionId).toBeTruthy();
  });
});

describe('planning (describeProfileForAI → match → previewFill)', () => {
  it('never exposes a blocked field to the AI descriptor set', () => {
    const vault = new FakeVault();
    const descriptors = vault.describeProfileForAI(PROFILE_ID);
    expect(descriptors.some((d) => d.key.startsWith('blocked.'))).toBe(false);
  });

  it('maps the passenger form onto vault keys and masks the passport in the preview', () => {
    const vault = new FakeVault();
    const o = new FillOrchestrator(vault, recordingBridge());
    const session = o.startSession({ profileId: PROFILE_ID, url: APPROVED_URL });
    const plan = o.planFill({ sessionId: session.sessionId!, profileId: PROFILE_ID, fields: FIELDS });

    expect(plan.standardKeys).toContain('identity.given_name');
    expect(plan.standardKeys).toContain('contact.email');
    expect(plan.sensitiveKeys).toContain('documents.passport_number');
    // Sensitive keys must never ride along in the batch-eligible list.
    expect(plan.standardKeys).not.toContain('documents.passport_number');

    const passport = plan.preview.find((p) => p.key === 'documents.passport_number');
    expect(passport?.requiresSeparateApproval).toBe(true);
    expect(passport?.display).not.toContain('Z4821907');

    // Meal preference has no stored value, so it is a missing detail.
    expect(plan.needsUserInput.some((m) => m.category === 'meal_preference')).toBe(true);
  });

  it('classifies password, CVV and card number as blocked, with no vault key', () => {
    const vault = new FakeVault();
    const descriptors = vault.describeProfileForAI(PROFILE_ID);
    const result = matchPageFieldsToVault(FIELDS, descriptors);
    const blockedRefs = result.blocked.map((b) => b.pageFieldRef);
    expect(blockedRefs).toContain('account-password');
    expect(blockedRefs).toContain('card-cvv');
    expect(blockedRefs).toContain('card-number');
    for (const b of result.blocked) expect(b.fieldKey).toBeNull();
  });
});

describe('approval gate', () => {
  it('refuses a batch approval that contains a sensitive key', () => {
    const vault = new FakeVault();
    const o = new FillOrchestrator(vault, recordingBridge());
    const session = o.startSession({ profileId: PROFILE_ID, url: APPROVED_URL });
    expect(() =>
      vault.recordApproval({
        sessionId: session.sessionId!,
        kind: 'fill_batch',
        fieldKeys: ['identity.given_name', 'documents.passport_number'],
        decision: 'approved',
        method: 'tap',
      }),
    ).toThrow(FakeVaultError);
  });

  it('fills only approved standard fields and writes nothing else', async () => {
    const vault = new FakeVault();
    const bridge = recordingBridge();
    const o = new FillOrchestrator(vault, bridge);
    const session = o.startSession({ profileId: PROFILE_ID, url: APPROVED_URL });
    const sessionId = session.sessionId!;

    const approval = vault.recordApproval({
      sessionId,
      kind: 'fill_batch',
      fieldKeys: ['identity.given_name', 'contact.email'],
      decision: 'approved',
      method: 'voice',
    });

    const report = await o.executeApprovedFills({
      sessionId,
      instructions: [
        { approvalId: approval.id, fieldKey: 'identity.given_name', pageFieldRef: '#pax-first' },
        { approvalId: approval.id, fieldKey: 'contact.email', pageFieldRef: '#pax-email' },
        // Not in the approval: must be refused.
        { approvalId: approval.id, fieldKey: 'contact.phone', pageFieldRef: '#pax-phone' },
      ],
    });

    expect(report.filled.map((f) => f.fieldKey)).toEqual(['identity.given_name', 'contact.email']);
    expect(report.refused.map((r) => r.fieldKey)).toEqual(['contact.phone']);
    expect(bridge.written.map((w) => w.ref)).toEqual(['#pax-first', '#pax-email']);
    expect(report.narration).toContain('not submitted anything');
  });

  it('refuses a sensitive field under a batch approval, and accepts its own approval once', async () => {
    const vault = new FakeVault();
    const bridge = recordingBridge();
    const o = new FillOrchestrator(vault, bridge);
    const sessionId = o.startSession({ profileId: PROFILE_ID, url: APPROVED_URL }).sessionId!;

    const batch = vault.recordApproval({
      sessionId,
      kind: 'fill_batch',
      fieldKeys: ['identity.given_name'],
      decision: 'approved',
      method: 'tap',
    });
    const underBatch = await o.executeApprovedFills({
      sessionId,
      instructions: [
        { approvalId: batch.id, fieldKey: 'documents.passport_number', pageFieldRef: '#pax-passport' },
      ],
    });
    expect(underBatch.filled).toHaveLength(0);
    expect(underBatch.refused).toHaveLength(1);

    const explicit = vault.recordApproval({
      sessionId,
      kind: 'sensitive_field',
      fieldKeys: ['documents.passport_number'],
      decision: 'approved',
      method: 'voice',
    });
    const first = await o.executeApprovedFills({
      sessionId,
      instructions: [
        { approvalId: explicit.id, fieldKey: 'documents.passport_number', pageFieldRef: '#pax-passport' },
      ],
    });
    expect(first.filled).toHaveLength(1);

    // Single use: the same approval cannot fill a second time.
    const replay = await o.executeApprovedFills({
      sessionId,
      instructions: [
        { approvalId: explicit.id, fieldKey: 'documents.passport_number', pageFieldRef: '#pax-passport' },
      ],
    });
    expect(replay.filled).toHaveLength(0);
    expect(replay.refused[0]?.reason).toContain('already been used');
  });

  it('refuses a denied approval', async () => {
    const vault = new FakeVault();
    const o = new FillOrchestrator(vault, recordingBridge());
    const sessionId = o.startSession({ profileId: PROFILE_ID, url: APPROVED_URL }).sessionId!;
    const denied = vault.recordApproval({
      sessionId,
      kind: 'fill_batch',
      fieldKeys: ['contact.email'],
      decision: 'denied',
      method: 'tap',
    });
    const report = await o.executeApprovedFills({
      sessionId,
      instructions: [{ approvalId: denied.id, fieldKey: 'contact.email', pageFieldRef: '#e' }],
    });
    expect(report.filled).toHaveLength(0);
    expect(report.refused[0]?.reason).toContain('approval');
  });

  it('never fills a blocked key even with an approval id in hand', async () => {
    const vault = new FakeVault();
    const bridge = recordingBridge();
    const o = new FillOrchestrator(vault, bridge);
    const sessionId = o.startSession({ profileId: PROFILE_ID, url: APPROVED_URL }).sessionId!;
    const approval = vault.recordApproval({
      sessionId,
      kind: 'fill_batch',
      fieldKeys: ['identity.given_name'],
      decision: 'approved',
      method: 'tap',
    });
    const report = await o.executeApprovedFills({
      sessionId,
      instructions: [
        { approvalId: approval.id, fieldKey: 'blocked.password', pageFieldRef: '#account-password' },
        { approvalId: approval.id, fieldKey: 'blocked.card_number', pageFieldRef: '#card-number' },
      ],
    });
    expect(report.filled).toHaveLength(0);
    expect(report.refused).toHaveLength(2);
    expect(bridge.written).toHaveLength(0);
    expect(report.refused[0]?.reason).toContain('never fills');
  });
});

describe('read-back and logging', () => {
  it('reports a value the page rejected rather than claiming success', async () => {
    const vault = new FakeVault();
    const o = new FillOrchestrator(vault, recordingBridge(false));
    const sessionId = o.startSession({ profileId: PROFILE_ID, url: APPROVED_URL }).sessionId!;
    const approval = vault.recordApproval({
      sessionId,
      kind: 'fill_batch',
      fieldKeys: ['contact.email'],
      decision: 'approved',
      method: 'tap',
    });
    const report = await o.executeApprovedFills({
      sessionId,
      instructions: [{ approvalId: approval.id, fieldKey: 'contact.email', pageFieldRef: '#e' }],
    });
    expect(report.filled).toHaveLength(0);
    expect(report.failed).toHaveLength(1);
    expect(vault.sessionSummary(sessionId)[0]?.status).toBe('rejected');
  });

  it('writes no profile value into the activity log', async () => {
    const vault = new FakeVault();
    const o = new FillOrchestrator(vault, recordingBridge());
    const sessionId = o.startSession({ profileId: PROFILE_ID, url: APPROVED_URL }).sessionId!;
    o.planFill({ sessionId, profileId: PROFILE_ID, fields: FIELDS });
    const approval = vault.recordApproval({
      sessionId,
      kind: 'fill_batch',
      fieldKeys: ['contact.email', 'identity.given_name'],
      decision: 'approved',
      method: 'tap',
    });
    await o.executeApprovedFills({
      sessionId,
      instructions: [
        { approvalId: approval.id, fieldKey: 'contact.email', pageFieldRef: '#e' },
        { approvalId: approval.id, fieldKey: 'identity.given_name', pageFieldRef: '#f' },
      ],
    });
    const joined = vault.activity.map((a) => a.message).join(' | ');
    expect(joined).not.toContain('priya.raman@example.com');
    expect(joined).not.toContain('Z4821907');
    expect(vault.activity.some((a) => a.stage === 'match')).toBe(true);
  });
});
