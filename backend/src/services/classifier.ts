import type { FieldAnalysis, FieldCategory, FormField, MatchSource } from '../schemas/field.js';
import { sensitivityOf, isNeverFillable } from './sensitivity.js';
import { explainField } from './explain.js';

/** Normalise free text for comparison: lowercase, strip punctuation, collapse spaces. */
export function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[_\-./\\]+/g, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * HTML autocomplete tokens are the single most reliable signal available, so
 * they are consulted first and trusted highly.
 */
const AUTOCOMPLETE_MAP: Record<string, FieldCategory> = {
  'honorific-prefix': 'title_honorific',
  name: 'full_name',
  'given-name': 'first_name',
  'additional-name': 'middle_name',
  'family-name': 'last_name',
  email: 'email',
  tel: 'phone',
  'tel-national': 'phone',
  bday: 'date_of_birth',
  sex: 'gender',
  'street-address': 'address_line1',
  'address-line1': 'address_line1',
  'address-line2': 'address_line2',
  'address-level2': 'city',
  'address-level1': 'state',
  'postal-code': 'postal_code',
  country: 'country',
  'country-name': 'country',
  'new-password': 'password',
  'current-password': 'password',
  'one-time-code': 'otp',
  'cc-number': 'card_number',
  'cc-exp': 'card_expiry',
  'cc-csc': 'cvv',
};

/**
 * Category keyword table. Longer, more specific phrases outrank shorter ones,
 * so "passport expiry date" is not mistaken for a passport number and
 * "emergency contact phone" is not mistaken for an emergency contact name.
 *
 * Synonyms of three characters or fewer only count on an exact match, so that
 * "from" and "to" can be used for flight forms without matching stray text.
 */
const KEYWORDS: Record<Exclude<FieldCategory, 'unknown'>, string[]> = {
  title_honorific: ['title', 'salutation', 'honorific', 'prefix'],
  full_name: [
    'full name',
    'name as on passport',
    'name on passport',
    'passenger name',
    'traveller name',
    'traveler name',
    'your name',
    'name',
  ],
  first_name: ['first name', 'given name', 'forename', 'first'],
  middle_name: ['middle name', 'middle initial', 'middle'],
  last_name: ['last name', 'surname', 'family name', 'last'],
  email: ['email address', 'e mail address', 'email', 'e mail', 'contact email'],
  phone: [
    'phone number',
    'mobile number',
    'contact number',
    'telephone number',
    'phone no',
    'telephone',
    'mobile',
    'phone',
    'cell',
  ],
  date_of_birth: ['date of birth', 'birth date', 'birthday', 'dob'],
  gender: ['gender', 'sex'],
  nationality: ['country of citizenship', 'nationality', 'citizenship'],
  address_line1: [
    'street address',
    'address line 1',
    'residential address',
    'house number and street',
    'address',
    'street',
  ],
  address_line2: ['address line 2', 'apartment', 'suite', 'unit', 'apt'],
  city: ['city or town', 'city', 'town'],
  state: ['state or province', 'province', 'state', 'region', 'county'],
  postal_code: ['postal code', 'post code', 'postcode', 'zip code', 'pin code', 'pincode', 'zip'],
  country: ['country of residence', 'country'],
  departure_location: [
    'departure airport',
    'departing from',
    'flying from',
    'leaving from',
    'departure city',
    'from airport',
    'origin',
    'departure',
    'from',
  ],
  destination: [
    'arrival airport',
    'destination airport',
    'destination city',
    'flying to',
    'going to',
    'arriving at',
    'to airport',
    'destination',
    'to',
  ],
  departure_date: [
    'date of departure',
    'departure date',
    'depart date',
    'departing on',
    'outbound date',
    'leaving on',
  ],
  return_date: ['date of return', 'return date', 'returning on', 'inbound date', 'coming back'],
  travel_date: ['date of travel', 'travel date', 'journey date', 'date'],
  passenger_count: [
    'number of passengers',
    'number of adults',
    'number of travellers',
    'passengers',
    'travellers',
    'travelers',
    'adults',
    'guests',
  ],
  seat_preference: ['seat preference', 'preferred seat', 'seat type', 'seating', 'seat'],
  meal_preference: [
    'meal preference',
    'special meal',
    'food preference',
    'dietary requirement',
    'meal choice',
    'dietary',
    'meal',
  ],
  frequent_flyer_number: [
    'frequent flyer number',
    'frequent flyer',
    'loyalty number',
    'mileage number',
    'membership number',
    'airline loyalty',
  ],
  assistance_needs: [
    'special assistance',
    'accessibility needs',
    'mobility assistance',
    'special needs',
    'wheelchair',
    'assistance',
  ],
  emergency_contact_name: [
    'emergency contact name',
    'emergency contact',
    'next of kin name',
    'next of kin',
  ],
  emergency_contact_phone: [
    'emergency contact phone',
    'emergency contact number',
    'emergency phone',
    'emergency number',
    'next of kin phone',
  ],
  passport_number: [
    'passport number',
    'travel document number',
    'document number',
    'passport no',
    'passport',
  ],
  passport_expiry: [
    'passport expiry date',
    'passport expiration date',
    'passport valid until',
    'passport expiry',
    'passport expiration',
    'document expiry',
  ],
  government_id: [
    'government id',
    'national id',
    'identity number',
    'social security',
    'aadhaar',
    'id number',
    'ssn',
  ],
  // Recognised only so they can be refused.
  password: ['confirm password', 'password', 'passcode', 'pin'],
  otp: [
    'one time password',
    'one time passcode',
    'verification code',
    'authentication code',
    'sms code',
    'otp',
  ],
  cvv: ['card verification value', 'card verification', 'cvv', 'cvc', 'csc'],
  card_number: ['credit card number', 'debit card number', 'card number', 'payment card', 'card no'],
  card_expiry: ['card expiry', 'card expiration', 'expiration date', 'expiry date', 'valid thru'],
  security_code: ['security code', 'security answer', 'secret code'],
};

function wholeWordIncludes(haystack: string, needle: string): boolean {
  const i = haystack.indexOf(needle);
  if (i === -1) return false;
  const before = i === 0 ? ' ' : haystack[i - 1];
  const afterIdx = i + needle.length;
  const after = afterIdx >= haystack.length ? ' ' : haystack[afterIdx];
  return before === ' ' && after === ' ';
}

/** Scores one piece of text against one category's keyword list. */
function scoreText(text: string, synonyms: string[]): number {
  const n = normalise(text);
  if (!n) return 0;
  let best = 0;
  for (const syn of synonyms) {
    // Specificity bonus: multi-word phrases are more trustworthy than single words.
    const bonus = Math.min((syn.split(' ').length - 1) * 0.015, 0.045);
    if (n === syn) {
      best = Math.max(best, 0.95 + bonus);
    } else if (syn.length > 3 && wholeWordIncludes(n, syn)) {
      best = Math.max(best, 0.78 + bonus);
    }
  }
  return Math.min(best, 1);
}

/** Weak fallbacks drawn from the input type when no text signal matched. */
function inputTypeHint(inputType: string): FieldCategory | null {
  switch (inputType.toLowerCase()) {
    case 'email':
      return 'email';
    case 'tel':
      return 'phone';
    case 'password':
      return 'password';
    default:
      return null;
  }
}

export interface Classification {
  category: FieldCategory;
  confidence: number;
  matchSource: MatchSource;
  ambiguous: boolean;
  alternateCategories: FieldCategory[];
}

/**
 * Classifies a single field deterministically. No network calls, no LLM.
 * Only the structure and labels supplied by the frontend are consulted.
 */
export function classifyField(field: FormField): Classification {
  // 1. A password input is a password, whatever it is labelled.
  if (field.inputType.toLowerCase() === 'password') {
    return {
      category: 'password',
      confidence: 0.99,
      matchSource: 'input_type',
      ambiguous: false,
      alternateCategories: [],
    };
  }

  // 2. The autocomplete attribute, when present and recognised, wins.
  const token = field.autocomplete?.trim().toLowerCase().split(/\s+/).pop() ?? '';
  const fromAutocomplete = AUTOCOMPLETE_MAP[token];
  if (fromAutocomplete) {
    return {
      category: fromAutocomplete,
      confidence: 0.98,
      matchSource: 'autocomplete_attribute',
      ambiguous: false,
      alternateCategories: [],
    };
  }

  // 3. Score every category across every available text source.
  const allTexts: Array<{ source: MatchSource; weight: number; text: string }> = [
    { source: 'label_exact', weight: 1.0, text: field.label ?? '' },
    { source: 'aria_label', weight: 0.95, text: field.ariaLabel ?? '' },
    { source: 'field_name', weight: 0.9, text: field.name ?? field.id },
    { source: 'placeholder', weight: 0.85, text: field.placeholder ?? '' },
    { source: 'nearby_text', weight: 0.65, text: field.nearbyText ?? '' },
  ];
  const texts = allTexts.filter((t) => t.text.trim().length > 0);

  const scores: Array<{ category: FieldCategory; score: number; source: MatchSource }> = [];
  for (const [category, synonyms] of Object.entries(KEYWORDS)) {
    let bestScore = 0;
    let bestSource: MatchSource = 'none';
    for (const t of texts) {
      const s = scoreText(t.text, synonyms) * t.weight;
      if (s > bestScore) {
        bestScore = s;
        bestSource = t.source === 'label_exact' && scoreText(t.text, synonyms) < 0.9
          ? 'label_partial'
          : t.source;
      }
    }
    if (bestScore > 0) {
      scores.push({ category: category as FieldCategory, score: bestScore, source: bestSource });
    }
  }

  scores.sort((a, b) => b.score - a.score);
  const top = scores[0];

  if (!top || top.score < 0.45) {
    const hint = inputTypeHint(field.inputType);
    if (hint) {
      return {
        category: hint,
        confidence: 0.6,
        matchSource: 'input_type',
        ambiguous: false,
        alternateCategories: [],
      };
    }
    return {
      category: 'unknown',
      confidence: 0,
      matchSource: 'none',
      ambiguous: false,
      alternateCategories: [],
    };
  }

  const second = scores[1];
  // Two categories within 0.05 of each other is not a decision we should make
  // silently; it is surfaced so the user can resolve it.
  const ambiguous = !!second && top.score - second.score < 0.05;

  return {
    category: top.category,
    confidence: Number(top.score.toFixed(2)),
    matchSource: top.source,
    ambiguous,
    alternateCategories: ambiguous && second ? [second.category] : [],
  };
}

/** Classifies a whole form and attaches a plain-language explanation per field. */
export function analyseFields(fields: FormField[]): FieldAnalysis[] {
  return fields.map((field) => {
    const c = classifyField(field);
    const sensitivity = sensitivityOf(c.category);
    return {
      fieldId: field.id,
      label: field.label ?? null,
      inputType: field.inputType,
      required: field.required ?? false,
      category: c.category,
      sensitivity,
      confidence: c.confidence,
      matchSource: c.matchSource,
      ambiguous: c.ambiguous,
      alternateCategories: c.alternateCategories,
      ...(field.options ? { options: field.options } : {}),
      explanation: explainField(field, c.category),
      fillable: !isNeverFillable(c.category),
    };
  });
}
