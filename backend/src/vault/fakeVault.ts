import { randomUUID } from 'node:crypto';
import type {
  ActivityEntry,
  AiFieldDescriptor,
  Approval,
  CatalogEntry,
  FillPreviewItem,
  FillRecord,
  LogInput,
  MainVaultApi,
  RecordApprovalInput,
  RevealForFillInput,
  RevealForFillResult,
  SiteCheck,
  StartSessionResult,
} from './contracts-mirror.js';

/**
 * In-memory stand-in for @sightline/vault, for backend development, tests and
 * the demo — used because the real vault package lives on database-work and is
 * not installed on this branch.
 *
 * SYNTHETIC DATA ONLY. This is not a Profile Vault: nothing is encrypted,
 * nothing is persisted, there is no PIN and no device binding. It exists so the
 * orchestrator can be exercised end to end, and it enforces the same rules the
 * real vault enforces so that the tests are meaningful:
 *
 *  - blocked.* keys throw NEVER_STORE on preview and reveal.
 *  - fill_batch approvals accept standard keys only.
 *  - sensitive_field approvals carry exactly one key, are single use, 60 s TTL.
 *  - fill_batch approvals expire after 5 minutes.
 *  - a denied approval is never usable.
 *
 * On merge, construct the real Vault instead; FillOrchestrator takes MainVaultApi
 * and needs no change.
 */

export class FakeVaultError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'FakeVaultError';
  }
}

const CATALOG: ReadonlyArray<Omit<CatalogEntry, 'builtin'>> = [
  { key: 'identity.title', category: 'identity', label: 'Title', sensitivity: 'standard', neverStore: false, format: 'enum', enumValues: ['Mr', 'Mrs', 'Ms', 'Dr'], autocomplete: ['honorific-prefix'], synonyms: ['salutation'] },
  { key: 'identity.given_name', category: 'identity', label: 'First name', sensitivity: 'standard', neverStore: false, format: 'text', enumValues: [], autocomplete: ['given-name'], synonyms: ['first name', 'forename'] },
  { key: 'identity.family_name', category: 'identity', label: 'Last name', sensitivity: 'standard', neverStore: false, format: 'text', enumValues: [], autocomplete: ['family-name'], synonyms: ['last name', 'surname'] },
  { key: 'identity.full_name', category: 'identity', label: 'Full name', sensitivity: 'standard', neverStore: false, format: 'text', enumValues: [], autocomplete: ['name'], synonyms: ['name'] },
  { key: 'identity.date_of_birth', category: 'identity', label: 'Date of birth', sensitivity: 'standard', neverStore: false, format: 'date', enumValues: [], autocomplete: ['bday'], synonyms: ['dob'] },
  { key: 'identity.nationality', category: 'identity', label: 'Nationality', sensitivity: 'standard', neverStore: false, format: 'country', enumValues: [], autocomplete: [], synonyms: ['citizenship'] },
  { key: 'contact.email', category: 'contact', label: 'Email address', sensitivity: 'standard', neverStore: false, format: 'email', enumValues: [], autocomplete: ['email'], synonyms: ['email'] },
  { key: 'contact.phone', category: 'contact', label: 'Phone number', sensitivity: 'standard', neverStore: false, format: 'tel', enumValues: [], autocomplete: ['tel'], synonyms: ['mobile number'] },
  { key: 'address.city', category: 'address', label: 'City', sensitivity: 'standard', neverStore: false, format: 'text', enumValues: [], autocomplete: ['address-level2'], synonyms: ['town'] },
  { key: 'travel.home_airport', category: 'travel', label: 'Home airport', sensitivity: 'standard', neverStore: false, format: 'airport', enumValues: [], autocomplete: [], synonyms: ['departure airport'] },
  { key: 'travel.seat_preference', category: 'travel', label: 'Seat preference', sensitivity: 'standard', neverStore: false, format: 'enum', enumValues: ['Aisle', 'Window', 'Middle'], autocomplete: [], synonyms: ['seat'] },
  { key: 'travel.meal_preference', category: 'travel', label: 'Meal preference', sensitivity: 'standard', neverStore: false, format: 'enum', enumValues: ['Standard', 'Vegetarian', 'Vegan'], autocomplete: [], synonyms: ['meal'] },
  { key: 'travel.frequent_flyer_number', category: 'travel', label: 'Frequent flyer number', sensitivity: 'standard', neverStore: false, format: 'text', enumValues: [], autocomplete: [], synonyms: ['loyalty number'] },
  { key: 'travel.assistance_needs', category: 'travel', label: 'Assistance needs', sensitivity: 'standard', neverStore: false, format: 'text', enumValues: [], autocomplete: [], synonyms: ['special assistance'] },
  { key: 'emergency.name', category: 'emergency', label: 'Emergency contact name', sensitivity: 'standard', neverStore: false, format: 'text', enumValues: [], autocomplete: [], synonyms: ['next of kin'] },
  { key: 'emergency.phone', category: 'emergency', label: 'Emergency contact phone', sensitivity: 'standard', neverStore: false, format: 'tel', enumValues: [], autocomplete: [], synonyms: [] },
  { key: 'documents.passport_number', category: 'documents', label: 'Passport number', sensitivity: 'sensitive', neverStore: false, format: 'text', enumValues: [], autocomplete: [], synonyms: ['passport'] },
  { key: 'documents.passport_expiry', category: 'documents', label: 'Passport expiry', sensitivity: 'sensitive', neverStore: false, format: 'date', enumValues: [], autocomplete: [], synonyms: [] },
  { key: 'blocked.password', category: 'blocked', label: 'Password', sensitivity: 'sensitive', neverStore: true, format: 'text', enumValues: [], autocomplete: ['new-password'], synonyms: [] },
  { key: 'blocked.one_time_code', category: 'blocked', label: 'One-time code', sensitivity: 'sensitive', neverStore: true, format: 'text', enumValues: [], autocomplete: ['one-time-code'], synonyms: ['otp'] },
  { key: 'blocked.card_number', category: 'blocked', label: 'Card number', sensitivity: 'sensitive', neverStore: true, format: 'text', enumValues: [], autocomplete: ['cc-number'], synonyms: [] },
  { key: 'blocked.card_security_code', category: 'blocked', label: 'Card security code', sensitivity: 'sensitive', neverStore: true, format: 'text', enumValues: [], autocomplete: ['cc-csc'], synonyms: ['cvv'] },
];

/** Synthetic demo values. Deliberately omits meal preference and city. */
const DEMO_VALUES: Readonly<Record<string, string>> = {
  'identity.title': 'Ms',
  'identity.given_name': 'Priya',
  'identity.family_name': 'Raman',
  'identity.full_name': 'Priya Raman',
  'identity.date_of_birth': '1991-04-17',
  'identity.nationality': 'India',
  'contact.email': 'priya.raman@example.com',
  'contact.phone': '+919820011234',
  'travel.home_airport': 'BOM',
  'travel.seat_preference': 'Aisle',
  'travel.frequent_flyer_number': 'AI7741920',
  'travel.assistance_needs': 'Guide to the gate',
  'emergency.name': 'Anil Raman',
  'emergency.phone': '+919820055678',
  'documents.passport_number': 'Z4821907',
  'documents.passport_expiry': '2031-08-02',
};

function mask(value: string): string {
  return value.length <= 2 ? '••' : '•'.repeat(Math.max(value.length - 2, 4)) + value.slice(-2);
}

interface Session {
  id: string;
  profileId: string;
  origin: string;
  host: string;
  status: 'active' | 'completed' | 'abandoned' | 'blocked';
  startedAt: string;
}

export interface FakeVaultOptions {
  /** Hosts treated as approved. Anything else is blocked as unknown. */
  approvedHosts?: string[];
  values?: Record<string, string>;
}

export class FakeVault implements MainVaultApi {
  private readonly values: Map<string, string>;
  private readonly approvedHosts: Set<string>;
  private readonly sessions = new Map<string, Session>();
  private readonly approvals = new Map<string, Approval>();
  private readonly fills = new Map<number, FillRecord & { value: string; previousValue: string }>();
  readonly activity: ActivityEntry[] = [];
  private nextFillId = 1;

  constructor(options: FakeVaultOptions = {}) {
    this.values = new Map(Object.entries(options.values ?? DEMO_VALUES));
    this.approvedHosts = new Set(options.approvedHosts ?? ['demo.sightline.local']);
  }

  getCatalog(): CatalogEntry[] {
    return CATALOG.map((c) => ({ ...c, builtin: true }));
  }

  findByAutocomplete(token: string): CatalogEntry | undefined {
    return this.getCatalog().find((c) => c.autocomplete.includes(token));
  }

  describeProfileForAI(_profileId: string): AiFieldDescriptor[] {
    // Blocked fields are never described to the AI layer at all.
    return CATALOG.filter((c) => !c.neverStore).map((c) => ({
      key: c.key,
      label: c.label,
      category: c.category,
      sensitivity: c.sensitivity,
      format: c.format,
      enumValues: c.enumValues,
      autocomplete: c.autocomplete,
      synonyms: c.synonyms,
      hasValue: this.values.has(c.key),
    }));
  }

  startSession(input: { profileId: string; url: string; pageTitle?: string }): StartSessionResult {
    let host: string;
    let origin: string;
    try {
      const parsed = new URL(input.url);
      host = parsed.host;
      origin = parsed.origin;
    } catch {
      const site: SiteCheck = {
        status: 'invalid',
        host: '',
        origin: '',
        explanation: 'That web address does not look valid, so I stopped.',
      };
      return {
        session: { id: randomUUID(), profileId: input.profileId, origin: '', host: '', status: 'blocked', blockReason: 'invalid', startedAt: new Date().toISOString(), endedAt: null },
        site,
      };
    }

    const approved = this.approvedHosts.has(host);
    const id = randomUUID();
    const session: Session = {
      id,
      profileId: input.profileId,
      origin,
      host,
      status: approved ? 'active' : 'blocked',
      startedAt: new Date().toISOString(),
    };
    this.sessions.set(id, session);

    return {
      session: {
        id,
        profileId: input.profileId,
        origin,
        host,
        status: session.status,
        blockReason: approved ? null : 'unknown',
        startedAt: session.startedAt,
        endedAt: null,
      },
      site: {
        status: approved ? 'approved' : 'unknown',
        host,
        origin,
        explanation: approved
          ? `You have approved ${host}, so I can help you fill this form.`
          : `I do not recognise ${host}, so I will not fill anything here until you approve it.`,
      },
    };
  }

  endSession(input: { sessionId: string; status: 'completed' | 'abandoned' }) {
    const s = this.requireSession(input.sessionId);
    s.status = input.status;
    return { id: s.id, profileId: s.profileId, origin: s.origin, host: s.host, status: s.status, blockReason: null, startedAt: s.startedAt, endedAt: new Date().toISOString() };
  }

  previewFill(input: { sessionId: string; fieldKeys: string[] }): FillPreviewItem[] {
    this.requireSession(input.sessionId);
    return input.fieldKeys.map((key) => {
      const entry = CATALOG.find((c) => c.key === key);
      if (!entry) throw new FakeVaultError('NOT_FOUND', `No catalog field "${key}".`);
      if (entry.neverStore) {
        throw new FakeVaultError(
          'NEVER_STORE',
          'Sightline never stores or fills passwords, one-time codes or card details.',
        );
      }
      const value = this.values.get(key);
      return {
        key,
        label: entry.label,
        sensitivity: entry.sensitivity,
        hasValue: !!value,
        display: value ? (entry.sensitivity === 'sensitive' ? mask(value) : value) : null,
        requiresSeparateApproval: entry.sensitivity === 'sensitive',
      };
    });
  }

  recordApproval(input: RecordApprovalInput): Approval {
    this.requireSession(input.sessionId);
    const keys = input.fieldKeys ?? [];

    for (const key of keys) {
      const entry = CATALOG.find((c) => c.key === key);
      if (entry?.neverStore) {
        throw new FakeVaultError('NEVER_STORE', `"${entry.label}" can never be filled.`);
      }
    }

    if (input.kind === 'fill_batch') {
      const sensitive = keys.filter(
        (k) => CATALOG.find((c) => c.key === k)?.sensitivity === 'sensitive',
      );
      if (sensitive.length > 0) {
        throw new FakeVaultError(
          'INVALID_INPUT',
          'A batch approval may only contain standard fields. Sensitive fields need their own approval.',
        );
      }
    }

    if (input.kind === 'sensitive_field' && keys.length !== 1) {
      throw new FakeVaultError(
        'INVALID_INPUT',
        'A sensitive-field approval must name exactly one field.',
      );
    }

    const ttlMs = input.kind === 'sensitive_field' ? 60_000 : 5 * 60_000;
    const approval: Approval = {
      id: randomUUID(),
      sessionId: input.sessionId,
      kind: input.kind,
      fieldKeys: keys,
      decision: input.decision,
      method: input.method,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + ttlMs).toISOString(),
      consumedAt: null,
    };
    this.approvals.set(approval.id, approval);
    return approval;
  }

  revealForFill(input: RevealForFillInput): RevealForFillResult {
    const session = this.requireSession(input.sessionId);
    if (session.status !== 'active') {
      throw new FakeVaultError('SESSION_CLOSED', 'That session is no longer open.');
    }

    const entry = CATALOG.find((c) => c.key === input.fieldKey);
    if (!entry) throw new FakeVaultError('NOT_FOUND', `No catalog field "${input.fieldKey}".`);
    if (entry.neverStore) {
      throw new FakeVaultError(
        'NEVER_STORE',
        'Sightline never fills passwords, one-time codes or card details.',
      );
    }

    const approval = this.approvals.get(input.approvalId);
    if (!approval) throw new FakeVaultError('APPROVAL_REQUIRED', 'I need your approval first.');
    if (approval.sessionId !== input.sessionId) {
      throw new FakeVaultError('APPROVAL_REQUIRED', 'That approval belongs to another session.');
    }
    if (approval.decision !== 'approved') {
      throw new FakeVaultError('APPROVAL_DENIED', 'You declined this field.');
    }
    if (Date.parse(approval.expiresAt) <= Date.now()) {
      throw new FakeVaultError('APPROVAL_EXPIRED', 'That approval has expired.');
    }
    if (!approval.fieldKeys.includes(input.fieldKey)) {
      throw new FakeVaultError('APPROVAL_REQUIRED', 'That field was not in the approval.');
    }
    if (approval.kind === 'sensitive_field') {
      if (approval.consumedAt) {
        throw new FakeVaultError('APPROVAL_USED', 'That approval has already been used.');
      }
      approval.consumedAt = new Date().toISOString();
    }

    const value = this.values.get(input.fieldKey);
    if (!value) throw new FakeVaultError('NOT_FOUND', 'There is no value saved for that field.');

    const fillId = this.nextFillId++;
    this.fills.set(fillId, {
      id: fillId,
      fieldKey: input.fieldKey,
      label: entry.label,
      pageFieldRef: input.pageFieldRef,
      pageLabel: input.pageLabel ?? null,
      sensitivity: entry.sensitivity,
      display: entry.sensitivity === 'sensitive' ? mask(value) : value,
      status: 'revealed',
      error: null,
      revealedAt: new Date().toISOString(),
      completedAt: null,
      value,
      previousValue: input.previousValue ?? '',
    });

    return { fillId, value };
  }

  markFillResult(input: { fillId: number; accepted: boolean; error?: string }): void {
    const fill = this.fills.get(input.fillId);
    if (!fill) throw new FakeVaultError('NOT_FOUND', 'Unknown fill.');
    fill.status = input.accepted ? 'verified' : 'rejected';
    fill.error = input.error ?? null;
    fill.completedAt = new Date().toISOString();
  }

  undoFill(fillId: number): { pageFieldRef: string; previousValue: string } {
    const fill = this.fills.get(fillId);
    if (!fill) throw new FakeVaultError('NOT_FOUND', 'Unknown fill.');
    fill.status = 'undone';
    return { pageFieldRef: fill.pageFieldRef, previousValue: fill.previousValue };
  }

  sessionSummary(_sessionId: string): FillRecord[] {
    return [...this.fills.values()].map(({ value: _v, previousValue: _p, ...rest }) => rest);
  }

  log(input: LogInput): ActivityEntry {
    const entry: ActivityEntry = {
      id: this.activity.length + 1,
      ts: new Date().toISOString(),
      stage: input.stage,
      importance: input.importance ?? 'detail',
      sessionId: input.sessionId ?? null,
      fieldKey: input.fieldKey ?? null,
      message: input.message,
    };
    this.activity.push(entry);
    return entry;
  }

  private requireSession(sessionId: string): Session {
    const s = this.sessions.get(sessionId);
    if (!s) throw new FakeVaultError('SESSION_CLOSED', 'That session is not open.');
    return s;
  }
}
