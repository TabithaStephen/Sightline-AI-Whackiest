import { z } from 'zod';

/**
 * Profile shape.
 *
 * IMPORTANT: in the real product the profile lives in the encrypted on-device
 * Profile Vault. The backend holds DEMO/DUMMY data only, behind the
 * ProfileProvider interface, so the database developer can substitute the real
 * on-device vault without any endpoint changing shape.
 *
 * Passwords, card numbers, security codes and one-time passcodes are
 * deliberately absent from this schema. They are never stored or filled.
 */
export const profileSchema = z.object({
  id: z.string(),
  identity: z
    .object({
      titleHonorific: z.string().optional(),
      fullName: z.string().optional(),
      firstName: z.string().optional(),
      middleName: z.string().optional(),
      lastName: z.string().optional(),
      dateOfBirth: z.string().optional(),
      gender: z.string().optional(),
      nationality: z.string().optional(),
    })
    .default({}),
  contact: z
    .object({
      email: z.string().optional(),
      phone: z.string().optional(),
    })
    .default({}),
  address: z
    .object({
      line1: z.string().optional(),
      line2: z.string().optional(),
      city: z.string().optional(),
      state: z.string().optional(),
      postalCode: z.string().optional(),
      country: z.string().optional(),
    })
    .default({}),
  travel: z
    .object({
      homeAirport: z.string().optional(),
      seatPreference: z.string().optional(),
      mealPreference: z.string().optional(),
      frequentFlyerNumber: z.string().optional(),
      assistanceNeeds: z.string().optional(),
    })
    .default({}),
  emergencyContact: z
    .object({
      name: z.string().optional(),
      phone: z.string().optional(),
    })
    .default({}),
  /** Sensitive: explicit approval required every single time one of these is used. */
  documents: z
    .object({
      passportNumber: z.string().optional(),
      passportExpiry: z.string().optional(),
      governmentIdNumber: z.string().optional(),
    })
    .default({}),
});

export type Profile = z.infer<typeof profileSchema>;

/** A partial update. Only known categories are accepted. */
export const profileUpdateSchema = profileSchema.partial().omit({ id: true });
export type ProfileUpdate = z.infer<typeof profileUpdateSchema>;
