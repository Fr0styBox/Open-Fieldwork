import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

// pnpm deploy does not reliably retain Prisma's generated sibling directory.
// Resolve real package locations so peer-dependent virtual-store names are irrelevant.
const [sourceManifest, targetManifest] = process.argv.slice(2);
if (!sourceManifest || !targetManifest) throw new Error('Provide source and deployed package.json paths');
const sourceRequire = createRequire(resolve(sourceManifest));
const sourceClient = sourceRequire.resolve('@prisma/client');
const generated = dirname(createRequire(sourceClient).resolve('.prisma/client/package.json'));
const targetRequire = createRequire(resolve(targetManifest));
const targetClient = targetRequire.resolve('@prisma/client');
const destination = resolve(dirname(targetClient), '../../.prisma/client');
if (!existsSync(resolve(generated, 'schema.prisma'))) throw new Error('Run prisma generate before packaging');
mkdirSync(destination, { recursive: true });
cpSync(generated, destination, { recursive: true });
const { PrismaClient } = targetRequire('@prisma/client');
if (typeof PrismaClient !== 'function') throw new Error('Generated Prisma client is missing from deployed package');
console.log('Generated Prisma client copied and module resolution verified.');
