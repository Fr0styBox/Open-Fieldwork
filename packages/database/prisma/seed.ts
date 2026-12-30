import { PrismaClient } from '@prisma/client';
import { randomBytes, scrypt as scryptCallback } from 'node:crypto';
import { promisify } from 'node:util';
const db = new PrismaClient();
const scrypt = promisify(scryptCallback);

/**
 * Creates the company and its first administrator on an empty database. Demo records are separate: `pnpm demo:seed`.
 * Safe to run again: existing rows and passwords are never overwritten.
 *
 * BOOTSTRAP_ADMIN_PASSWORD  required, at least 12 characters (`pnpm setup:env` generates one)
 * BOOTSTRAP_ADMIN_EMAIL     default admin@open-fieldwork.local
 * BOOTSTRAP_COMPANY_NAME    default "My Company" (change it later in Settings)
 * BOOTSTRAP_CURRENCY        ISO 4217 code, default USD (Settings can change it until financial documents exist)
 * BOOTSTRAP_TIME_ZONE       IANA time zone, default UTC
 */
function bootstrapSettings() {
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD ?? '';
  if (password.length < 12) throw new Error('Set BOOTSTRAP_ADMIN_PASSWORD to at least 12 characters before seeding');
  if (/^CHANGE_ME/i.test(password))
    throw new Error('BOOTSTRAP_ADMIN_PASSWORD still holds the example placeholder; choose a real password');
  const email = (process.env.BOOTSTRAP_ADMIN_EMAIL || 'admin@open-fieldwork.local').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('BOOTSTRAP_ADMIN_EMAIL must be an email address');
  const companyName = (process.env.BOOTSTRAP_COMPANY_NAME || 'My Company').trim().slice(0, 200);
  const currency = (process.env.BOOTSTRAP_CURRENCY || 'USD').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('BOOTSTRAP_CURRENCY must be a three-letter ISO 4217 code');
  const timeZone = (process.env.BOOTSTRAP_TIME_ZONE || 'UTC').trim();
  try {
    new Intl.DateTimeFormat('en', { timeZone });
  } catch {
    throw new Error('BOOTSTRAP_TIME_ZONE must be an IANA time zone such as Europe/London');
  }
  return { password, email, companyName, currency, timeZone };
}

async function main() {
  const { password, email, companyName, currency, timeZone } = bootstrapSettings();
  const companyId = 'main-company';
  await db.company.upsert({
    where: { id: companyId },
    update: {},
    create: {
      id: companyId,
      name: companyName,
      currency,
      timeZone,
    },
  });
  for (const name of ['Referral', 'Google', 'Facebook', 'Instagram', 'Flyer', 'Vehicle wrap', 'Event', 'Other']) {
    const normalizedName = name.toLowerCase();
    await db.leadSource.upsert({
      where: { companyId_normalizedName: { companyId, normalizedName } },
      update: {},
      create: { companyId, name, normalizedName },
    });
  }
  const salt = randomBytes(16).toString('hex');
  const hash = (await scrypt(password, salt, 64)) as Buffer;
  const admin = await db.user.upsert({
    where: { email },
    update: {},
    create: {
      id: 'bootstrap-admin',
      companyId,
      email,
      name: 'Administrator',
      role: 'ADMIN',
      passwordHash: `scrypt:${salt}:${hash.toString('hex')}`,
    },
  });
  console.log(`Seed complete. Administrator: ${admin.email}. Existing records and passwords are never overwritten.`);
}
main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
