/**
 * Built-in field catalog (Concept Doc §8). Seeded/updated on every open, so
 * edits here roll out without a migration.
 *
 * `autocomplete` = HTML autocomplete tokens (WHATWG spec) — the most reliable
 * deterministic signal. `synonyms` = lower-case label fragments used for the
 * rule-based matcher before falling back to the LLM (Concept Doc §11 AI layer).
 */
import type { FieldCategory, Sensitivity, ValueFormat } from './contracts';

export interface CatalogSeed {
  key: string;
  category: FieldCategory;
  label: string;
  sensitivity: Sensitivity;
  format?: ValueFormat;
  enumValues?: string[];
  autocomplete?: string[];
  synonyms?: string[];
  neverStore?: boolean;
}

export const BUILTIN_FIELDS: CatalogSeed[] = [
  // ── Identity ────────────────────────────────────────────────────────────
  { key: 'identity.title', category: 'identity', label: 'Title', sensitivity: 'standard', format: 'enum',
    enumValues: ['Mr', 'Ms', 'Mrs', 'Mx', 'Dr'], autocomplete: ['honorific-prefix'], synonyms: ['title', 'salutation', 'prefix'] },
  { key: 'identity.given_name', category: 'identity', label: 'First name', sensitivity: 'standard',
    autocomplete: ['given-name'], synonyms: ['first name', 'given name', 'forename', 'fname'] },
  { key: 'identity.middle_name', category: 'identity', label: 'Middle name', sensitivity: 'standard',
    autocomplete: ['additional-name'], synonyms: ['middle name', 'middle initial'] },
  { key: 'identity.family_name', category: 'identity', label: 'Last name', sensitivity: 'standard',
    autocomplete: ['family-name'], synonyms: ['last name', 'surname', 'family name', 'lname'] },
  { key: 'identity.full_name', category: 'identity', label: 'Full name', sensitivity: 'standard',
    autocomplete: ['name'], synonyms: ['full name', 'name as per', 'your name', 'passenger name'] },
  { key: 'identity.date_of_birth', category: 'identity', label: 'Date of birth', sensitivity: 'standard', format: 'date',
    autocomplete: ['bday', 'bday-day', 'bday-month', 'bday-year'], synonyms: ['date of birth', 'dob', 'birth date', 'birthday'] },
  { key: 'identity.gender', category: 'identity', label: 'Gender', sensitivity: 'standard', format: 'enum',
    enumValues: ['Female', 'Male', 'Non-binary', 'Prefer not to say'], autocomplete: ['sex'], synonyms: ['gender', 'sex'] },
  { key: 'identity.nationality', category: 'identity', label: 'Nationality', sensitivity: 'standard', format: 'country',
    synonyms: ['nationality', 'citizenship'] },

  // ── Contact ─────────────────────────────────────────────────────────────
  { key: 'contact.email', category: 'contact', label: 'Email address', sensitivity: 'standard', format: 'email',
    autocomplete: ['email'], synonyms: ['email', 'e-mail', 'email address', 'email id'] },
  { key: 'contact.phone', category: 'contact', label: 'Phone number', sensitivity: 'standard', format: 'tel',
    autocomplete: ['tel', 'tel-national', 'mobile'], synonyms: ['phone', 'mobile', 'mobile number', 'phone number', 'contact number', 'cell'] },
  { key: 'contact.phone_country_code', category: 'contact', label: 'Phone country code', sensitivity: 'standard',
    autocomplete: ['tel-country-code'], synonyms: ['country code', 'isd code', 'dial code'] },

  // ── Address ─────────────────────────────────────────────────────────────
  { key: 'address.line1', category: 'address', label: 'Address line 1', sensitivity: 'standard',
    autocomplete: ['address-line1', 'street-address'], synonyms: ['address', 'address line 1', 'street', 'house', 'flat'] },
  { key: 'address.line2', category: 'address', label: 'Address line 2', sensitivity: 'standard',
    autocomplete: ['address-line2'], synonyms: ['address line 2', 'apartment', 'landmark', 'area', 'locality'] },
  { key: 'address.city', category: 'address', label: 'City', sensitivity: 'standard',
    autocomplete: ['address-level2'], synonyms: ['city', 'town', 'district'] },
  { key: 'address.state', category: 'address', label: 'State', sensitivity: 'standard',
    autocomplete: ['address-level1'], synonyms: ['state', 'province', 'region'] },
  { key: 'address.postal_code', category: 'address', label: 'Postal code', sensitivity: 'standard',
    autocomplete: ['postal-code'], synonyms: ['pin code', 'pincode', 'postal code', 'zip', 'postcode'] },
  { key: 'address.country', category: 'address', label: 'Country', sensitivity: 'standard', format: 'country',
    autocomplete: ['country', 'country-name'], synonyms: ['country'] },

  // ── Travel preferences ──────────────────────────────────────────────────
  { key: 'travel.home_airport', category: 'travel', label: 'Home airport', sensitivity: 'standard', format: 'airport',
    synonyms: ['from', 'origin', 'departure airport', 'home airport'] },
  { key: 'travel.seat_preference', category: 'travel', label: 'Seat preference', sensitivity: 'standard', format: 'enum',
    enumValues: ['Aisle', 'Window', 'Middle', 'No preference'], synonyms: ['seat preference', 'seat'] },
  { key: 'travel.meal_preference', category: 'travel', label: 'Meal preference', sensitivity: 'standard', format: 'enum',
    enumValues: ['Vegetarian', 'Non-vegetarian', 'Vegan', 'Jain', 'Hindu (no beef)', 'Diabetic', 'No meal'],
    synonyms: ['meal', 'meal preference', 'food preference'] },
  { key: 'travel.frequent_flyer_airline', category: 'travel', label: 'Frequent-flyer airline', sensitivity: 'standard',
    synonyms: ['frequent flyer airline', 'loyalty programme', 'loyalty program'] },
  { key: 'travel.frequent_flyer_number', category: 'travel', label: 'Frequent-flyer number', sensitivity: 'standard',
    synonyms: ['frequent flyer', 'ff number', 'loyalty number', 'membership number'] },
  { key: 'travel.assistance_needs', category: 'travel', label: 'Assistance needs', sensitivity: 'standard',
    synonyms: ['special assistance', 'assistance', 'wheelchair', 'special requirements', 'ssr'] },

  // ── Emergency contact ───────────────────────────────────────────────────
  { key: 'emergency.name', category: 'emergency', label: 'Emergency contact name', sensitivity: 'standard',
    synonyms: ['emergency contact', 'emergency contact name', 'next of kin'] },
  { key: 'emergency.phone', category: 'emergency', label: 'Emergency contact phone', sensitivity: 'standard', format: 'tel',
    synonyms: ['emergency phone', 'emergency contact number', 'emergency mobile'] },
  { key: 'emergency.relationship', category: 'emergency', label: 'Emergency contact relationship', sensitivity: 'standard',
    synonyms: ['relationship', 'relation'] },

  // ── Travel & ID documents (sensitive: explicit approval every time, masked) ─
  { key: 'documents.passport_number', category: 'documents', label: 'Passport number', sensitivity: 'sensitive',
    synonyms: ['passport number', 'passport no', 'passport'] },
  { key: 'documents.passport_expiry', category: 'documents', label: 'Passport expiry date', sensitivity: 'sensitive', format: 'date',
    synonyms: ['passport expiry', 'expiry date', 'date of expiry', 'valid until'] },
  { key: 'documents.passport_issuing_country', category: 'documents', label: 'Passport issuing country', sensitivity: 'sensitive',
    format: 'country', synonyms: ['issuing country', 'country of issue', 'place of issue'] },
  { key: 'documents.government_id_type', category: 'documents', label: 'Government ID type', sensitivity: 'sensitive', format: 'enum',
    enumValues: ['PAN', 'Voter ID', 'Driving licence'], synonyms: ['id type', 'id proof', 'document type'] },
  { key: 'documents.government_id_number', category: 'documents', label: 'Government ID number', sensitivity: 'sensitive',
    synonyms: ['id number', 'pan', 'voter id', 'licence number', 'license number'] },

  // ── Never stored in the MVP (Concept Doc §8 + §16 DPDP note) ─────────────
  { key: 'blocked.password', category: 'blocked', label: 'Password', sensitivity: 'sensitive', neverStore: true,
    autocomplete: ['current-password', 'new-password'], synonyms: ['password', 'passcode', 'pin'] },
  { key: 'blocked.one_time_code', category: 'blocked', label: 'One-time passcode', sensitivity: 'sensitive', neverStore: true,
    autocomplete: ['one-time-code'], synonyms: ['otp', 'one time password', 'verification code'] },
  { key: 'blocked.card_number', category: 'blocked', label: 'Card number', sensitivity: 'sensitive', neverStore: true,
    autocomplete: ['cc-number'], synonyms: ['card number', 'credit card', 'debit card'] },
  { key: 'blocked.card_security_code', category: 'blocked', label: 'Card security code', sensitivity: 'sensitive', neverStore: true,
    autocomplete: ['cc-csc'], synonyms: ['cvv', 'cvc', 'security code'] },
  { key: 'blocked.card_expiry', category: 'blocked', label: 'Card expiry', sensitivity: 'sensitive', neverStore: true,
    autocomplete: ['cc-exp', 'cc-exp-month', 'cc-exp-year'], synonyms: ['card expiry', 'mm/yy'] },
  { key: 'blocked.card_holder_name', category: 'blocked', label: 'Name on card', sensitivity: 'sensitive', neverStore: true,
    autocomplete: ['cc-name'], synonyms: ['name on card', 'cardholder name'] },
  { key: 'blocked.upi_pin', category: 'blocked', label: 'UPI PIN', sensitivity: 'sensitive', neverStore: true,
    synonyms: ['upi pin', 'mpin'] },
  { key: 'blocked.aadhaar_number', category: 'blocked', label: 'Aadhaar number', sensitivity: 'sensitive', neverStore: true,
    synonyms: ['aadhaar', 'aadhar', 'uid number'] },
];

export const NEVER_STORE_AUTOCOMPLETE = new Set(
  BUILTIN_FIELDS.filter((f) => f.neverStore).flatMap((f) => f.autocomplete ?? []),
);
