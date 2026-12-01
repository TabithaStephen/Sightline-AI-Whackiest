import type { FieldCategory } from '../schemas/field.js';

/**
 * Maps the backend's page-field categories onto the vault's catalog keys.
 *
 * The backend classifies what a field on the page is ASKING FOR; the vault
 * stores what the user HAS, keyed by catalog key. This table is the join.
 * Keys are taken verbatim from database/src/catalog.ts.
 */
export const CATEGORY_TO_VAULT_KEY: Partial<Record<FieldCategory, string>> = {
  title_honorific: 'identity.title',
  full_name: 'identity.full_name',
  first_name: 'identity.given_name',
  middle_name: 'identity.middle_name',
  last_name: 'identity.family_name',
  date_of_birth: 'identity.date_of_birth',
  gender: 'identity.gender',
  nationality: 'identity.nationality',

  email: 'contact.email',
  phone: 'contact.phone',

  city: 'address.city',
  state: 'address.state',
  postal_code: 'address.postal_code',
  country: 'address.country',

  departure_location: 'travel.home_airport',
  seat_preference: 'travel.seat_preference',
  meal_preference: 'travel.meal_preference',
  frequent_flyer_number: 'travel.frequent_flyer_number',
  assistance_needs: 'travel.assistance_needs',

  emergency_contact_name: 'emergency.name',
  emergency_contact_phone: 'emergency.phone',

  passport_number: 'documents.passport_number',
  passport_expiry: 'documents.passport_expiry',
  government_id: 'documents.government_id_number',

  // Blocked keys. Mapped only so the backend can name them when it refuses;
  // the vault throws NEVER_STORE for any attempt to read or write these.
  password: 'blocked.password',
  otp: 'blocked.one_time_code',
  cvv: 'blocked.card_security_code',
  security_code: 'blocked.card_security_code',
  card_number: 'blocked.card_number',
  card_expiry: 'blocked.card_expiry',
};

/**
 * Categories with no vault key, and why.
 *
 * journey  — about this particular trip, not about the person. Always user input.
 * no_key   — the vault catalog has no equivalent field. See NOTE below.
 */
export const UNMAPPED_CATEGORIES: Partial<Record<FieldCategory, 'journey' | 'no_key'>> = {
  destination: 'journey',
  departure_date: 'journey',
  return_date: 'journey',
  travel_date: 'journey',
  passenger_count: 'journey',
  // NOTE / flagged to the database team: the catalog has address.city, .state,
  // .postal_code and .country but NO street-address field. Street address
  // therefore has no key and falls through to missing-detail handling.
  // vault.addCustomField({ label: 'Street address', category: 'address' }) covers it.
  address_line1: 'no_key',
  address_line2: 'no_key',
  unknown: 'no_key',
};

export function vaultKeyFor(category: FieldCategory): string | null {
  return CATEGORY_TO_VAULT_KEY[category] ?? null;
}

/** True for catalog keys the vault refuses to store or reveal, ever. */
export function isBlockedKey(key: string | null): boolean {
  return !!key && key.startsWith('blocked.');
}
