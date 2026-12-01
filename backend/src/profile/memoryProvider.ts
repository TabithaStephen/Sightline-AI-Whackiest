import { readFileSync } from 'node:fs';
import { config } from '../config.js';
import { profileSchema, type Profile, type ProfileUpdate } from '../schemas/profile.js';
import type { ProfileProvider } from './provider.js';
import demoProfile from '../fixtures/demo-profile.json' with { type: 'json' };

/**
 * In-memory profile provider for the hackathon demo.
 *
 * DUMMY DATA ONLY. This exists so the backend can be developed, demonstrated
 * and tested independently of the database work. It is not a Profile Vault:
 * nothing is encrypted, nothing is persisted, and no real user's details
 * belong here. Swap in a real ProfileProvider for anything beyond the demo.
 */
export class MemoryProfileProvider implements ProfileProvider {
  private readonly profiles = new Map<string, Profile>();
  private readonly source: string;

  constructor() {
    let seed: unknown = demoProfile;
    this.source = 'bundled demo profile (dummy data)';

    if (config.demoProfilePath) {
      try {
        seed = JSON.parse(readFileSync(config.demoProfilePath, 'utf8'));
        this.source = `demo profile file (dummy data): ${config.demoProfilePath}`;
      } catch {
        console.warn(
          '[sightline] SIGHTLINE_DEMO_PROFILE could not be read; using the bundled demo profile.',
        );
      }
    }

    const parsed = profileSchema.safeParse(seed);
    if (parsed.success) {
      this.profiles.set(parsed.data.id, parsed.data);
    } else {
      console.warn('[sightline] demo profile did not validate; starting with no profile.');
    }
  }

  async getProfile(profileId: string): Promise<Profile | null> {
    return this.profiles.get(profileId) ?? null;
  }

  async updateProfile(profileId: string, update: ProfileUpdate): Promise<Profile> {
    const existing =
      this.profiles.get(profileId) ?? profileSchema.parse({ id: profileId });

    // Shallow merge per category, so a partial update does not wipe siblings.
    const merged: Profile = {
      id: profileId,
      identity: { ...existing.identity, ...(update.identity ?? {}) },
      contact: { ...existing.contact, ...(update.contact ?? {}) },
      address: { ...existing.address, ...(update.address ?? {}) },
      travel: { ...existing.travel, ...(update.travel ?? {}) },
      emergencyContact: { ...existing.emergencyContact, ...(update.emergencyContact ?? {}) },
      documents: { ...existing.documents, ...(update.documents ?? {}) },
    };

    this.profiles.set(profileId, merged);
    return merged;
  }

  describe(): string {
    return this.source;
  }
}

/** The profile id used throughout the demo. */
export const DEMO_PROFILE_ID = 'demo-traveller';
