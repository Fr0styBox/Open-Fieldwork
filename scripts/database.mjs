import { spawnSync } from 'node:child_process';
const command = process.argv[2];
if (!['migrate', 'seed'].includes(command)) throw new Error('Use migrate or seed');
const result = spawnSync(
  process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm',
  ['--filter', '@open-fieldwork/database', command],
  { stdio: 'inherit', shell: process.platform === 'win32', env: process.env },
);
process.exit(result.status ?? 1);
