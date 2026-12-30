import { spawn } from 'node:child_process';
const children = [];
function start(name, args) {
  const child = spawn(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    // Next.js would otherwise send anonymous usage data to its makers.
    env: { NEXT_TELEMETRY_DISABLED: '1', ...process.env },
  });
  children.push(child);
  child.on('exit', (code) => {
    if (code) console.error(`${name} stopped with exit ${code}`);
  });
}
start('api', ['--filter', '@open-fieldwork/api', 'dev']);
start('web', ['--filter', '@open-fieldwork/web', 'dev']);
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    children.forEach((child) => child.kill());
    process.exit(0);
  });
