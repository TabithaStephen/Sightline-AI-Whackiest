import { z } from 'zod';

/**
 * A single form field as detected on the page by the frontend / browser bridge.
 *
 * The frontend owns detection; the backend only ever sees what is sent here.
 * The backend never inspects the user's browser itself.
 */
export const selectOptionSchema = z.object({
  value: z.string(),
  label: z.string().optional(),
});

export const formFieldSchema = z.object({
  /** Stable identifier the frontend can use to write the value back. Required. */
  id: z.string().min(1, 'field id is required'),
  /** Visible label text, if the page has one. */
  label: z.string().optional(),
  /** DOM name attribute. */
  name: z.string().optional(),
  /** input/select/textarea type, e.g. text, email, tel, date, select, password. */
  inputType: z.string().default('text'),
  placeholder: z.string().optional(),
  required: z.boolean().optional(),
  /** HTML autocomplete token, e.g. "given-name". Strongest classification signal. */
  autocomplete: z.string().optional(),
  ariaLabel: z.string().optional(),
  ariaDescription: z.string().optional(),
  /** Text near the field, used when the field has no usable label. */
  nearbyText: z.string().optional(),
  options: z.array(selectOptionSchema).optional(),
  maxLength: z.number().int().positive().optional(),
  pattern: z.string().optional(),
  /** Validation / error message currently shown for this field. */
  errorMessage: z.string().optional(),
});

export type SelectOption = z.infer<typeof selectOptionSchema>;
export type FormField = z.infer<typeof formFieldSchema>;

/**
 * What kind of information a field is asking for.
 * Deterministic classification maps every field to exactly one of these.
 */
export const FIELD_CATEGORIES = [
  'title_honorific',
  'full_name',
  'first_name',
  'middle_name',
  'last_name',
  'email',
  'phone',
  'date_of_birth',
  'gender',
  'nationality',
  'address_line1',
  'address_line2',
  'city',
  'state',
  'postal_code',
  'country',
  'departure_location',
  'destination',
  'departure_date',
  'return_date',
  'travel_date',
  'passenger_count',
  'seat_preference',
  'meal_preference',
  'frequent_flyer_number',
  'assistance_needs',
  'emergency_contact_name',
  'emergency_contact_phone',
  'passport_number',
  'passport_expiry',
  'government_id',
  // Categories the backend recognises only so that it can refuse to fill them.
  'password',
  'otp',
  'cvv',
  'card_number',
  'card_expiry',
  'security_code',
  'unknown',
] as const;

export const fieldCategorySchema = z.enum(FIELD_CATEGORIES);
export type FieldCategory = (typeof FIELD_CATEGORIES)[number];

/**
 * standard       — may be filled once the user approves the preview.
 * sensitive      — requires explicit, per-use approval; value is masked in previews.
 * never_fill     — never stored, never previewed, never filled, in any circumstance.
 */
export const sensitivitySchema = z.enum(['standard', 'sensitive', 'never_fill']);
export type Sensitivity = z.infer<typeof sensitivitySchema>;

export const matchSourceSchema = z.enum([
  'autocomplete_attribute',
  'field_name',
  'label_exact',
  'label_partial',
  'placeholder',
  'aria_label',
  'nearby_text',
  'input_type',
  'none',
]);
export type MatchSource = z.infer<typeof matchSourceSchema>;

/** Result of classifying one field. */
export const fieldAnalysisSchema = z.object({
  fieldId: z.string(),
  label: z.string().nullable(),
  inputType: z.string(),
  required: z.boolean(),
  category: fieldCategorySchema,
  sensitivity: sensitivitySchema,
  confidence: z.number().min(0).max(1),
  matchSource: matchSourceSchema,
  /** True when two or more categories scored too closely to choose between. */
  ambiguous: z.boolean(),
  alternateCategories: z.array(fieldCategorySchema),
  options: z.array(selectOptionSchema).optional(),
  /** Short, plain-language, voice-friendly description of what the field wants. */
  explanation: z.string(),
  fillable: z.boolean(),
});
export type FieldAnalysis = z.infer<typeof fieldAnalysisSchema>;
