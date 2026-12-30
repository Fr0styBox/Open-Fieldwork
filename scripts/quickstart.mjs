#!/usr/bin/env node
// One command from a fresh clone to a running app with demo data:
//
//   pnpm quickstart             everything below, then the development servers until Ctrl+C
//   pnpm quickstart --no-demo   the same with an empty company
//
// It checks Node.js, pnpm and Docker, installs dependencies, writes .env with generated passwords, starts the local
// services in Docker, applies the migrations, creates the first administrator and adds the demo records. Every step can
// be repeated safely: an existing .env, database and company are kept.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const windows = process.platform === 'win32';
const demo = !process.argv.includes('--no-demo');

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}
function works(command, args) {
  return spawnSync(command, args, { cwd: root, stdio: 'ignore', shell: windows }).status === 0;
}
function step(title, command, args) {
  console.log(`\n> ${title}`);
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', shell: windows });
  if (result.status !== 0) fail(`"${title}" failed. Fix the problem above and run pnpm quickstart again.`);
}

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 12))
  fail(`Open Fieldwork needs Node.js 22.12 or newer; this is ${process.versions.node}. See https://nodejs.org`);
if (!works('pnpm', ['--version'])) fail('pnpm is missing. Install it with: npm install --global pnpm');
if (!works('docker', ['compose', 'version']))
  fail('Docker with Compose v2 is missing. See https://docs.docker.com/get-docker/');
if (!works('docker', ['info'])) fail('Docker is installed but not running. Start it and run pnpm quickstart again.');

step('Installing dependencies', 'pnpm', ['install', '--frozen-lockfile']);
step('Writing .env (an existing one is kept)', 'pnpm', ['setup:env']);
step('Starting PostgreSQL, file storage and the mail catcher', 'pnpm', ['infra:up']);
step('Generating the database client', 'pnpm', ['db:generate']);
step('Applying database migrations', 'pnpm', ['db:migrate']);
step('Creating the company and first administrator', 'pnpm', ['db:seed']);

// Shell variables win over .env, as with `node --env-file`.
const settings = { ...parseEnv(readFileSync(join(root, '.env'), 'utf8')), ...process.env };
const web = (settings.WEB_ORIGIN || 'http://localhost:3100').split(',')[0].replace(/\/$/, '');

console.log('\n> Starting the API and the web app (the first start takes up to a minute)');
const servers = spawn(process.execPath, ['--env-file=.env', 'scripts/dev.mjs'], { cwd: root, stdio: 'inherit' });
servers.on('exit', (code) => process.exit(code ?? 0));
// This process stays until the servers have stopped.
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => servers.kill(signal));

async function ready(url) {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  console.error(`\n${url} did not answer within three minutes; see the messages above.`);
  servers.kill();
  process.exit(1);
}
// The API first: the web app logs an error for every request that it cannot pass on yet.
await ready(`http://127.0.0.1:${settings.PORT || 4100}/api/v1/health`);
await ready(`${web}/api/v1/health`);
if (demo && existsSync(join(root, 'scripts/seed-demo.mjs'))) {
  console.log('\n> Adding demo records');
  const added = spawnSync(process.execPath, ['--env-file=.env', 'scripts/seed-demo.mjs'], {
    cwd: root,
    stdio: 'inherit',
  });
  if (added.status !== 0) console.error('The demo records could not all be added; the app itself is running.');
}
console.log(`
Open Fieldwork is running.

  App        ${web}
  Sign in    ${settings.BOOTSTRAP_ADMIN_EMAIL}
  Password   ${settings.BOOTSTRAP_ADMIN_PASSWORD}   (also in .env)
  Email      http://localhost:${settings.MAILPIT_WEB_PORT || 58025}   every message the app sends lands here
  API docs   http://localhost:${settings.PORT || 4100}/api/docs

Press Ctrl+C to stop. Start again with pnpm dev; stop the Docker services with pnpm infra:down.
`);
