import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { validateBody } from '../middleware/validate.js';
import { ApiError } from '../middleware/errors.js';
import { formFieldSchema } from '../schemas/field.js';
import { pageContextSchema } from '../schemas/page.js';
import { analyseFields } from '../services/classifier.js';
import { matchFields } from '../services/matcher.js';
import { detectMissing } from '../services/missing.js';
import { getProfileProvider } from '../profile/provider.js';
import { DEMO_PROFILE_ID } from '../profile/memoryProvider.js';

export const formRouter = Router();

const fieldsBody = z.object({
  fields: z.array(formFieldSchema).min(1, 'at least one field is required').max(300),
  page: pageContextSchema.optional(),
  profileId: z.string().optional(),
});

/**
 * POST /api/form/analyze
 * Classifies every detected field and explains it in plain language.
 * Deterministic: no profile data is read and no LLM is called.
 */
formRouter.post('/form/analyze', validateBody(fieldsBody), (req, res) => {
  const { fields } = req.body as z.infer<typeof fieldsBody>;
  const analyses = analyseFields(fields);

  res.json({
    ok: true,
    data: {
      fieldCount: analyses.length,
      fields: analyses,
      summary: {
        recognised: analyses.filter((a) => a.category !== 'unknown').length,
        unrecognised: analyses.filter((a) => a.category === 'unknown').length,
        required: analyses.filter((a) => a.required).length,
        sensitive: analyses.filter((a) => a.sensitivity === 'sensitive').length,
        neverFillable: analyses.filter((a) => a.sensitivity === 'never_fill').length,
        ambiguous: analyses.filter((a) => a.ambiguous).length,
      },
    },
    aiMode: config.ai.mode,
  });
});

/**
 * POST /api/profile/match
 * Matches classified fields against the profile. Runs entirely in the backend;
 * no profile value is ever sent to an AI provider.
 */
formRouter.post('/profile/match', validateBody(fieldsBody), async (req, res) => {
  const { fields, profileId } = req.body as z.infer<typeof fieldsBody>;
  const id = profileId ?? DEMO_PROFILE_ID;
  const profile = await getProfileProvider().getProfile(id);
  if (!profile) {
    throw new ApiError(404, 'profile_not_found', `No profile found for id "${id}".`);
  }

  const analyses = analyseFields(fields);
  const matches = matchFields(analyses, profile);
  const byId = new Map(analyses.map((a) => [a.fieldId, a]));

  res.json({
    ok: true,
    data: {
      profileId: id,
      matches: matches.map((m) => {
        const a = byId.get(m.fieldId);
        return {
          fieldId: m.fieldId,
          label: a?.label ?? null,
          category: m.category,
          profileAttribute: m.profileAttribute,
          // Sensitive values are not returned here. Use /api/fill/preview.
          valueAvailable: !!m.value,
          confidence: m.confidence,
          derived: m.derived,
          ambiguous: a?.ambiguous ?? false,
          sensitivity: a?.sensitivity ?? 'standard',
          unavailableReason: m.unavailableReason,
        };
      }),
      summary: {
        matched: matches.filter((m) => !!m.value).length,
        unmatched: matches.filter((m) => !m.value).length,
        ambiguous: analyses.filter((a) => a.ambiguous).length,
      },
    },
    aiMode: config.ai.mode,
  });
});

/**
 * POST /api/form/missing
 * Lists everything the user must supply, confirm or approve.
 */
formRouter.post('/form/missing', validateBody(fieldsBody), async (req, res) => {
  const { fields, profileId } = req.body as z.infer<typeof fieldsBody>;
  const id = profileId ?? DEMO_PROFILE_ID;
  const profile = await getProfileProvider().getProfile(id);
  if (!profile) {
    throw new ApiError(404, 'profile_not_found', `No profile found for id "${id}".`);
  }

  const analyses = analyseFields(fields);
  const matches = matchFields(analyses, profile);

  res.json({ ok: true, data: detectMissing(analyses, matches), aiMode: config.ai.mode });
});
