import type { FieldAnalysis, FieldCategory } from '../schemas/field.js';
import type { Profile } from '../schemas/profile.js';

/**
 * Profile matching.
 *
 * This runs entirely inside the backend with no network calls and no LLM. The
 * concept document is explicit that the AI service receives page structure and
 * field labels, never stored profile values — this module is why that holds:
 * values are read here, after classification, and never travel to a model.
 */

/** Which profile attribute answers each field category. */
const CATEGORY_TO_ATTRIBUTE: Partial<Record<FieldCategory, string>> = {
  title_honorific: 'identity.titleHonorific',
  full_name: 'identity.fullName',
  first_name: 'identity.firstName',
  middle_name: 'identity.middleName',
  last_name: 'identity.lastName',
  date_of_birth: 'identity.dateOfBirth',
  gender: 'identity.gender',
  nationality: 'identity.nationality',
  email: 'contact.email',
  phone: 'contact.phone',
  address_line1: 'address.line1',
  address_line2: 'address.line2',
  city: 'address.city',
  state: 'address.state',
  postal_code: 'address.postalCode',
  country: 'address.country',
  departure_location: 'travel.homeAirport',
  seat_preference: 'travel.seatPreference',
  meal_preference: 'travel.mealPreference',
  frequent_flyer_number: 'travel.frequentFlyerNumber',
  assistance_needs: 'travel.assistanceNeeds',
  emergency_contact_name: 'emergencyContact.name',
  emergency_contact_phone: 'emergencyContact.phone',
  passport_number: 'documents.passportNumber',
  passport_expiry: 'documents.passportExpiry',
  government_id: 'documents.governmentIdNumber',
};

/**
 * Categories no profile can answer, because they are about this particular
 * journey rather than about the person. These are expected to need user input.
 */
const JOURNEY_SPECIFIC = new Set<FieldCategory>([
  'destination',
  'departure_date',
  'return_date',
  'travel_date',
  'passenger_count',
]);

function readAttribute(profile: Profile, path: string): string | undefined {
  const [group, key] = path.split('.');
  if (!group || !key) return undefined;
  const section = (profile as unknown as Record<string, Record<string, string | undefined>>)[group];
  const value = section?.[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

export interface ProfileMatch {
  fieldId: string;
  category: FieldCategory;
  /** The profile attribute the value came from. A path, never a value. */
  profileAttribute: string | null;
  value: string | undefined;
  /** Confidence that this value belongs in this field. */
  confidence: number;
  /** True when the value was composed or split from other attributes. */
  derived: boolean;
  /** Why no value is available, when that is the case. */
  unavailableReason: 'journey_specific' | 'not_in_profile' | 'never_fillable' | null;
}

/**
 * Resolves one classified field against the profile.
 *
 * Handles direct hits, plus two common derivations: building a full name from
 * its parts, and splitting a full name when only the whole is stored.
 */
export function matchField(analysis: FieldAnalysis, profile: Profile): ProfileMatch {
  const base = {
    fieldId: analysis.fieldId,
    category: analysis.category,
  };

  if (analysis.sensitivity === 'never_fill') {
    return {
      ...base,
      profileAttribute: null,
      value: undefined,
      confidence: 0,
      derived: false,
      unavailableReason: 'never_fillable',
    };
  }

  if (JOURNEY_SPECIFIC.has(analysis.category)) {
    return {
      ...base,
      profileAttribute: null,
      value: undefined,
      confidence: 0,
      derived: false,
      unavailableReason: 'journey_specific',
    };
  }

  const attribute = CATEGORY_TO_ATTRIBUTE[analysis.category];
  if (!attribute) {
    return {
      ...base,
      profileAttribute: null,
      value: undefined,
      confidence: 0,
      derived: false,
      unavailableReason: 'not_in_profile',
    };
  }

  const direct = readAttribute(profile, attribute);
  if (direct) {
    return {
      ...base,
      profileAttribute: attribute,
      value: direct,
      confidence: analysis.confidence,
      derived: false,
      unavailableReason: null,
    };
  }

  // Derivation: assemble a full name from its parts.
  if (analysis.category === 'full_name') {
    const parts = [
      readAttribute(profile, 'identity.firstName'),
      readAttribute(profile, 'identity.middleName'),
      readAttribute(profile, 'identity.lastName'),
    ].filter((p): p is string => !!p);
    if (parts.length >= 2) {
      return {
        ...base,
        profileAttribute: 'identity.firstName+identity.lastName',
        value: parts.join(' '),
        confidence: Number((analysis.confidence * 0.95).toFixed(2)),
        derived: true,
        unavailableReason: null,
      };
    }
  }

  // Derivation: split a stored full name when only the whole is available.
  if (analysis.category === 'first_name' || analysis.category === 'last_name') {
    const full = readAttribute(profile, 'identity.fullName');
    if (full) {
      const tokens = full.split(/\s+/).filter(Boolean);
      const picked = analysis.category === 'first_name' ? tokens.at(0) : tokens.at(-1);
      if (picked && tokens.length >= 2) {
        return {
          ...base,
          profileAttribute: 'identity.fullName',
          value: picked,
          confidence: Number((analysis.confidence * 0.85).toFixed(2)),
          derived: true,
          unavailableReason: null,
        };
      }
    }
  }

  return {
    ...base,
    profileAttribute: attribute,
    value: undefined,
    confidence: 0,
    derived: false,
    unavailableReason: 'not_in_profile',
  };
}

export function matchFields(analyses: FieldAnalysis[], profile: Profile): ProfileMatch[] {
  return analyses.map((a) => matchField(a, profile));
}
