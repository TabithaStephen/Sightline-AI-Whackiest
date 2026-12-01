import type { Profile, ProfileUpdate } from '../schemas/profile.js';

/**
 * THE DATABASE INTEGRATION SEAM.
 *
 * Every endpoint reads profile data through this interface and nothing else.
 * The database developer can supply an implementation backed by the encrypted
 * on-device Profile Vault, and no route, schema or response shape has to change.
 *
 * The backend's own implementation (memoryProvider) holds DEMO/DUMMY DATA ONLY.
 * Real user profile information is not stored on the backend: the concept
 * document places the Profile Vault on the user's device, encrypted, unlocked
 * by biometrics or a PIN, and this interface exists to keep it that way.
 */
export interface ProfileProvider {
  /** Returns the profile, or null when there is none for this id. */
  getProfile(profileId: string): Promise<Profile | null>;

  /** Applies a partial update and returns the result. */
  updateProfile(profileId: string, update: ProfileUpdate): Promise<Profile>;

  /** Human-readable description of where this data comes from, for /api/health. */
  describe(): string;
}

let active: ProfileProvider | null = null;

/** Called once at startup, and by the database developer to swap in the vault. */
export function setProfileProvider(provider: ProfileProvider): void {
  active = provider;
}

export function getProfileProvider(): ProfileProvider {
  if (!active) throw new Error('No ProfileProvider has been registered.');
  return active;
}
