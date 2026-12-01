/**
 * Create a demo vault with the Concept Doc §9 passenger ("Priya").
 *
 *   npm run seed:demo -- ./sightline-demo.db 482915 http://localhost:5173
 *
 * Meal preference is deliberately left empty so the demo shows the
 * missing-detail prompt. Delete the .db file to start over.
 */
import { existsSync } from 'node:fs';
import { Vault } from '../src';

async function main() {
  const [path = './sightline-demo.db', pin = '482915', demoSite = 'http://localhost:5173'] = process.argv.slice(2);
  if (existsSync(path)) throw new Error(`${path} already exists — delete it first.`);
  const vault = Vault.open({ path });
  const { profileId, recoveryCode } = await vault.setup({ pin, profileName: 'Priya' });
  const details: Record<string, string> = {
    'identity.title': 'Ms',
    'identity.given_name': 'Priya',
    'identity.family_name': 'Raman',
    'identity.full_name': 'Priya Raman',
    'identity.date_of_birth': '1998-03-14',
    'identity.gender': 'Female',
    'identity.nationality': 'India',
    'contact.email': 'priya.raman@example.com',
    'contact.phone_country_code': '+91',
    'contact.phone': '9845012345',
    'address.line1': '42, 3rd Cross, Indiranagar',
    'address.city': 'Bengaluru',
    'address.state': 'Karnataka',
    'address.postal_code': '560038',
    'address.country': 'India',
    'travel.home_airport': 'BLR',
    'travel.seat_preference': 'Aisle',
    'travel.assistance_needs': 'Visual impairment – please assist at boarding',
    'emergency.name': 'Arjun Raman',
    'emergency.phone': '9845067890',
    'emergency.relationship': 'Brother',
    'documents.passport_number': 'Z4829173',
    'documents.passport_expiry': '2031-08-30',
    'documents.passport_issuing_country': 'India',
  };
  for (const [key, value] of Object.entries(details)) vault.setField({ profileId, key, value, source: 'setup' });
  vault.approveSite({ profileId, url: demoSite, displayName: 'SkyBook (demo)' });
  vault.close();
  console.log(`Demo vault written to ${path}\n  PIN: ${pin}\n  Recovery code: ${recoveryCode}\n  Profile: ${profileId}\n  Approved site: ${demoSite}`);
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
