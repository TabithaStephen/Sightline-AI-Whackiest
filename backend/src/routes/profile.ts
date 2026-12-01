import { Router } from 'express';
import { config } from '../config.js';
import { validateBody } from '../middleware/validate.js';
import { ApiError } from '../middleware/errors.js';
import { profileUpdateSchema, type ProfileUpdate } from '../schemas/profile.js';
import { getProfileProvider } from '../profile/provider.js';
import { DEMO_PROFILE_ID } from '../profile/memoryProvider.js';
import { maskValue } from '../services/sensitivity.js';
import type { Profile } from '../schemas/profile.js';

export const profileRouter = Router();

/**
 * Sensitive document values are masked on the way out, so a profile read can
 * be displayed or narrated without exposing a passport number.
 */
function redactForDisplay(profile: Profile): Profile {
  const documents = { ...profile.documents };
  for (const key of Object.keys(documents) as Array<keyof typeof documents>) {
    const value = documents[key];
    if (value) documents[key] = maskValue(value);
  }
  return { ...profile, documents };
}

/** GET /api/profile — demo profile, with sensitive document values masked. */
profileRouter.get('/profile', async (req, res) => {
  const id = typeof req.query.profileId === 'string' ? req.query.profileId : DEMO_PROFILE_ID;
  const profile = await getProfileProvider().getProfile(id);
  if (!profile) {
    throw new ApiError(404, 'profile_not_found', `No profile found for id "${id}".`);
  }
  res.json({
    ok: true,
    data: {
      profile: redactForDisplay(profile),
      source: getProfileProvider().describe(),
      notice:
        'Demo data only. In the product the profile lives in the encrypted on-device Profile Vault, not on the backend.',
    },
    aiMode: config.ai.mode,
  });
});

/** PUT /api/profile — updates the demo profile (dummy data only). */
profileRouter.put('/profile', validateBody(profileUpdateSchema), async (req, res) => {
  const id = typeof req.query.profileId === 'string' ? req.query.profileId : DEMO_PROFILE_ID;
  const updated = await getProfileProvider().updateProfile(id, req.body as ProfileUpdate);
  res.json({
    ok: true,
    data: { profile: redactForDisplay(updated), source: getProfileProvider().describe() },
    aiMode: config.ai.mode,
  });
});
