import { z } from 'zod';
import { fieldCategorySchema, matchSourceSchema, sensitivitySchema } from './field.js';

/**
 * How a single field stands in a proposed fill.
 *
 * ready                     — matched, non-sensitive, will be filled if the user approves.
 * needs_explicit_approval   — matched but sensitive; needs its own approval every time.
 * needs_input               — no profile value available; the user must supply it.
 * blocked                   — a credential-class field. Never filled, under any approval.
 */
export const fillStatusSchema = z.enum([
  'ready',
  'needs_explicit_approval',
  'needs_input',
  'blocked',
]);
export type FillStatus = z.infer<typeof fillStatusSchema>;

export const previewItemSchema = z.object({
  fieldId: z.string(),
  label: z.string().nullable(),
  category: fieldCategorySchema,
  /**
   * The value the backend proposes to fill.
   *
   * - standard fields: the real value, so the frontend can read it back to the user.
   * - sensitive fields: MASKED. The real value is released only by /api/fill/approve.
   * - no match or blocked: null.
   */
  proposedValue: z.string().nullable(),
  /** True when proposedValue is a mask rather than the real value. */
  masked: z.boolean(),
  /** True when the backend holds a value it could fill (even if masked here). */
  valueAvailable: z.boolean(),
  confidence: z.number().min(0).max(1),
  matchSource: matchSourceSchema,
  /** Which profile attribute the value came from, e.g. "contact.email". Never a value. */
  profileAttribute: z.string().nullable(),
  sensitivity: sensitivitySchema,
  requiresApproval: z.boolean(),
  required: z.boolean(),
  ambiguous: z.boolean(),
  fillStatus: fillStatusSchema,
  /** Plain-language, voice-friendly sentence describing this proposed fill. */
  explanation: z.string(),
});
export type PreviewItem = z.infer<typeof previewItemSchema>;

export const fillPreviewSchema = z.object({
  previewId: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
  profileId: z.string(),
  items: z.array(previewItemSchema),
  summary: z.object({
    totalFields: z.number(),
    readyToFill: z.number(),
    needExplicitApproval: z.number(),
    needUserInput: z.number(),
    blocked: z.number(),
  }),
  /** One short sentence suitable for immediate narration. */
  narration: z.string(),
  /** Standing guarantee, echoed so the frontend can display it. */
  notice: z.string(),
});
export type FillPreview = z.infer<typeof fillPreviewSchema>;

// --- Requests -------------------------------------------------------------

export const fillApproveRequestSchema = z.object({
  previewId: z.string().min(1),
  /** Exactly the fields the user approved. Anything not listed is not returned. */
  approvedFieldIds: z.array(z.string().min(1)),
  /**
   * Fields the user has explicitly approved for sensitive use, this time only.
   * A sensitive field must appear in BOTH arrays to be released.
   */
  explicitlyApprovedSensitiveFieldIds: z.array(z.string().min(1)).default([]),
});
export type FillApproveRequest = z.infer<typeof fillApproveRequestSchema>;

export const approvedFillSchema = z.object({
  fieldId: z.string(),
  label: z.string().nullable(),
  value: z.string(),
  sensitivity: sensitivitySchema,
});
export type ApprovedFill = z.infer<typeof approvedFillSchema>;

export const withheldFillSchema = z.object({
  fieldId: z.string(),
  label: z.string().nullable(),
  reason: z.enum([
    'not_approved',
    'sensitive_not_explicitly_approved',
    'never_fillable',
    'no_value_available',
    'unknown_field',
  ]),
  message: z.string(),
});
export type WithheldFill = z.infer<typeof withheldFillSchema>;

export const fillApprovalResultSchema = z.object({
  previewId: z.string(),
  /** Only these values may be written to the page. */
  approvedFills: z.array(approvedFillSchema),
  withheld: z.array(withheldFillSchema),
  narration: z.string(),
  notice: z.string(),
});
export type FillApprovalResult = z.infer<typeof fillApprovalResultSchema>;
