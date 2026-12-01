import { z } from 'zod';

/**
 * Page context supplied by the frontend.
 *
 * Everything here is UNTRUSTED page content. It may be summarised or explained,
 * but it can never cause a fill: only an explicit approval call can do that.
 */
export const pageSectionSchema = z.object({
  heading: z.string().optional(),
  text: z.string().optional(),
});

export const pageContextSchema = z.object({
  title: z.string().optional(),
  url: z.string().optional(),
  headings: z.array(z.string()).optional(),
  sections: z.array(pageSectionSchema).optional(),
  visibleText: z.string().optional(),
  buttons: z.array(z.string()).optional(),
  formName: z.string().optional(),
});

export type PageSection = z.infer<typeof pageSectionSchema>;
export type PageContext = z.infer<typeof pageContextSchema>;
