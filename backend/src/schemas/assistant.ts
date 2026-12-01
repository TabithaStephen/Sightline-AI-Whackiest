import { z } from 'zod';
import { formFieldSchema } from './field.js';
import { pageContextSchema } from './page.js';

/** Intents the assistant recognises. Detected deterministically, LLM only assists. */
export const INTENTS = [
  'fill_form',
  'explain_page',
  'explain_field',
  'find_field',
  'missing_information',
  'next_step',
  'read_page',
  'compare_options',
  'navigate_section',
  'help',
  'stop',
  'unknown',
] as const;

export const intentSchema = z.enum(INTENTS);
export type Intent = (typeof INTENTS)[number];

export const assistantCommandRequestSchema = z.object({
  /** The user's command, typed or transcribed from speech by the frontend. */
  command: z.string().min(1, 'command is required').max(2000),
  page: pageContextSchema.optional(),
  fields: z.array(formFieldSchema).max(300).optional(),
  profileId: z.string().optional(),
});
export type AssistantCommandRequest = z.infer<typeof assistantCommandRequestSchema>;

export const suggestedActionSchema = z.object({
  /** What the frontend should do next. Never a submit or a payment. */
  type: z.enum([
    'show_fill_preview',
    'show_page_explanation',
    'show_field_explanation',
    'focus_field',
    'show_missing_information',
    'read_text',
    'stop_speaking',
    'none',
  ]),
  /** Endpoint the frontend should call to carry the action out, when applicable. */
  endpoint: z.string().nullable(),
  fieldId: z.string().nullable(),
});
export type SuggestedAction = z.infer<typeof suggestedActionSchema>;

export const assistantCommandResponseSchema = z.object({
  intent: intentSchema,
  intentConfidence: z.number().min(0).max(1),
  /** Short, conversational, voice-length answer. */
  answer: z.string(),
  suggestedAction: suggestedActionSchema,
  /** Structured detail relevant to the intent; shape depends on intent. */
  detail: z.record(z.unknown()).nullable(),
});
export type AssistantCommandResponse = z.infer<typeof assistantCommandResponseSchema>;

// --- Page explanation -----------------------------------------------------

export const pageExplainRequestSchema = z.object({
  page: pageContextSchema,
  fields: z.array(formFieldSchema).max(300).optional(),
  /** When set, explain just this one field instead of the whole page. */
  fieldId: z.string().optional(),
});
export type PageExplainRequest = z.infer<typeof pageExplainRequestSchema>;

export const pageAnalysisSchema = z.object({
  purpose: z.string(),
  mainSections: z.array(z.string()),
  importantInformation: z.array(z.string()),
  whatToDoNext: z.string(),
  confusingElements: z.array(z.string()),
  relevantActions: z.array(z.string()),
  narration: z.string(),
});
export type PageAnalysis = z.infer<typeof pageAnalysisSchema>;
