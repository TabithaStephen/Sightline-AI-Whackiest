import type { FieldCategory, FormField } from '../schemas/field.js';

/**
 * Plain-language explanations of what each kind of field is asking for.
 *
 * These are deliberately short, conversational and non-technical, so that they
 * work when spoken aloud. "Please provide your departure airport using the
 * designated airport code" becomes "Which airport would you like to fly from?".
 *
 * This is deterministic and needs no AI, so explanations are always available.
 */
const FIELD_EXPLANATIONS: Record<FieldCategory, string> = {
  title_honorific: 'How you would like to be addressed, such as Mr, Mrs, Ms or Dr.',
  full_name: 'Your full name, written the way it appears on your passport.',
  first_name: 'Your first name, the name your friends would call you by.',
  middle_name: 'Your middle name, if you have one. You can leave this empty.',
  last_name: 'Your last name, also called your surname or family name.',
  email: 'Your email address, so they can send you your booking details.',
  phone: 'Your phone number, in case they need to reach you about the trip.',
  date_of_birth: 'The day, month and year you were born.',
  gender: 'Your gender, as it appears on your travel document.',
  nationality: 'The country you are a citizen of.',
  address_line1: 'The street and house or building number where you live.',
  address_line2: 'Any extra part of your address, like a flat or apartment number.',
  city: 'The city or town where you live.',
  state: 'The state, province or region where you live.',
  postal_code: 'The postal code, sometimes called a ZIP or PIN code, for your address.',
  country: 'The country where you live.',
  departure_location: 'Which airport would you like to fly from?',
  destination: 'Which airport would you like to fly to?',
  departure_date: 'The date you would like to travel out on.',
  return_date: 'The date you would like to come back on.',
  travel_date: 'The date you would like to travel.',
  passenger_count: 'How many people are travelling.',
  seat_preference: 'Where you would prefer to sit, for example an aisle seat.',
  meal_preference: 'What kind of meal you would like on the flight.',
  frequent_flyer_number: 'Your airline membership number, if you have one.',
  assistance_needs: 'Any help you would like at the airport or on the plane.',
  emergency_contact_name: 'The name of someone they can contact in an emergency.',
  emergency_contact_phone: 'The phone number of your emergency contact.',
  passport_number: 'The number printed on your passport. This is sensitive, so Sightline will ask you before entering it.',
  passport_expiry: 'The date your passport stops being valid. This is sensitive, so Sightline will ask you before entering it.',
  government_id: 'A government identity number. This is sensitive, so Sightline will ask you before entering it.',
  password: 'A password. Sightline never fills passwords — please type this yourself.',
  otp: 'A one-time code sent to you. Sightline never fills these — please type it yourself.',
  cvv: 'The security number on your card. Sightline never fills card details — please enter this yourself.',
  card_number: 'Your card number. Sightline never fills card details — please enter this yourself.',
  card_expiry: 'Your card expiry date. Sightline never fills card details — please enter this yourself.',
  security_code: 'A security code. Sightline never fills security codes — please enter this yourself.',
  unknown: 'Sightline is not sure what this field is asking for. Would you like me to read it out?',
};

export function explanationForCategory(category: FieldCategory): string {
  return FIELD_EXPLANATIONS[category];
}

/**
 * Explains one field. Falls back to the page's own wording when the category is
 * unknown, so the user always gets something useful rather than nothing.
 */
export function explainField(field: FormField, category: FieldCategory): string {
  const base = FIELD_EXPLANATIONS[category];
  if (category !== 'unknown') {
    if (field.options && field.options.length > 0 && field.options.length <= 6) {
      const choices = field.options.map((o) => o.label ?? o.value).join(', ');
      return `${base} The choices are: ${choices}.`;
    }
    return base;
  }

  const wording = field.label ?? field.ariaLabel ?? field.placeholder ?? field.name;
  if (wording) {
    return `This field is labelled "${wording}". Sightline is not sure what it wants, so you may need to fill it in yourself.`;
  }
  return base;
}
