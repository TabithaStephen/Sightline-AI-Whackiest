import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { validateBody } from '../middleware/validate.js';
import { formFieldSchema } from '../schemas/field.js';
import { matchNarration, matchPageFieldsToVault } from '../vault/matching.js';

export const vaultRouter = Router();

/**
 * Value-free vault-key matching.
 *
 * The caller supplies the output of vault.describeProfileForAI() — catalog
 * keys, labels and hasValue flags, never values — together with the detected
 * page fields. The response says WHICH KEY belongs in which page field, and
 * nothing about what any value is.
 *
 * There is deliberately no HTTP endpoint that returns a profile value. Reading
 * a value requires vault.revealForFill(), which per the vault contract is
 * main-process only and is reached through FillOrchestrator, not over HTTP.
 */
const descriptorSchema = z.object({
  key: z.string(),
  label: z.string(),
  category: z.enum([
    'identity',
    'contact',
    'address',
    'travel',
    'emergency',
    'documents',
    'custom',
    'blocked',
  ]),
  sensitivity: z.enum(['standard', 'sensitive']),
  format: z.enum(['text', 'date', 'email', 'tel', 'enum', 'country', 'airport']),
  enumValues: z.array(z.string()).default([]),
  autocomplete: z.array(z.string()).default([]),
  synonyms: z.array(z.string()).default([]),
  hasValue: z.boolean(),
});

const matchBody = z.object({
  fields: z.array(formFieldSchema).min(1).max(300),
  /** Exactly what vault.describeProfileForAI(profileId) returns. */
  profileDescriptors: z.array(descriptorSchema).max(400),
});

vaultRouter.post('/vault/match', validateBody(matchBody), (req, res) => {
  const { fields, profileDescriptors } = req.body as z.infer<typeof matchBody>;
  const result = matchPageFieldsToVault(fields, profileDescriptors);

  res.json({
    ok: true,
    data: {
      matches: result.matches,
      standardKeysWithValues: result.standardKeysWithValues,
      sensitiveKeysWithValues: result.sensitiveKeysWithValues,
      needsUserInput: result.needsUserInput,
      blocked: result.blocked,
      unresolvedForAi: result.unresolvedForAi,
      narration: matchNarration(result),
      notice:
        'Keys only. No profile value is returned by any HTTP endpoint; values come from ' +
        'vault.revealForFill() in the Electron main process, after an approval.',
    },
    aiMode: config.ai.mode,
  });
});
