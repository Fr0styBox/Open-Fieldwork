#!/usr/bin/env node
// Developer Certificate of Origin check (CONTRIBUTING.md): every non-merge commit in <base>..<head> must carry a
// "Signed-off-by: Name <email>" trailer for its author's email. Read-only.
//
//   node scripts/check-dco.mjs <base> [head]
import { execFileSync } from 'node:child_process';

const [base, head = 'HEAD'] = process.argv.slice(2);
if (!base) {
  console.error('Usage: node scripts/check-dco.mjs <base> [head]');
  process.exit(2);
}

// Dependabot signs its commits off with another address than the one it commits with.
const DEPENDABOT = '49699333+dependabot[bot]@users.noreply.github.com';
const DEPENDABOT_SIGNOFF = 'support@github.com';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const commits = git('rev-list', '--no-merges', `${base}..${head}`).split('\n').filter(Boolean);
const problems = [];
for (const sha of commits) {
  const [authorEmail, subject] = git('show', '-s', '--format=%ae%n%s', sha).split('\n');
  const body = git('show', '-s', '--format=%B', sha);
  const signoffs = [...body.matchAll(/^Signed-off-by: .+ <([^>]+)>\s*$/gim)].map((match) => match[1].toLowerCase());
  const expected = authorEmail === DEPENDABOT ? DEPENDABOT_SIGNOFF : authorEmail.toLowerCase();
  if (!signoffs.includes(expected))
    problems.push(`${sha.slice(0, 12)} "${subject}": no Signed-off-by for the author ${authorEmail}`);
}
for (const problem of problems) console.log(`FAIL ${problem}`);
console.log(`${problems.length ? 'FAILED' : 'PASSED'}: ${commits.length} commit(s) checked`);
if (problems.length) console.log('Sign off with `git rebase --signoff <base>` and force-push (see CONTRIBUTING.md).');
process.exit(problems.length ? 1 : 0);
