#!/usr/bin/env node
// Prints the release notes of one version from CHANGELOG.md, after checking that the tag, the root package.json and the
// changelog agree. Used by .github/workflows/release.yml.
//
//   node scripts/release-notes.mjs v0.2.0
import { readFileSync } from 'node:fs';

const tag = process.argv[2] || '';
const version = tag.replace(/^v/, '');
const fail = (message) => {
  console.error(message);
  process.exit(1);
};
if (!/^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(tag))
  fail(`Usage: node scripts/release-notes.mjs v0.2.0 (got "${tag}")`);
const { version: packaged, repository } = JSON.parse(readFileSync('package.json', 'utf8'));
if (packaged !== version) fail(`package.json has version ${packaged}, but the tag is ${tag}`);

const lines = readFileSync('CHANGELOG.md', 'utf8').split(/\r?\n/);
const start = lines.findIndex((line) => line.startsWith(`## [${version}]`));
if (start < 0) fail(`CHANGELOG.md has no section "## [${version}]"`);
if (/unreleased/i.test(lines[start])) fail(`Set the release date in CHANGELOG.md: ${lines[start]}`);
const length = lines.slice(start + 1).findIndex((line) => line.startsWith('## ') || /^\[[^\]]+\]: /.test(line));
const notes = lines
  .slice(start + 1, length < 0 ? undefined : start + 1 + length)
  .join('\n')
  .trim();
if (!notes) fail(`The CHANGELOG.md section of ${version} is empty`);
// Relative links work in CHANGELOG.md but not on a release page: point them at the files of this version.
const files = `${repository.url.replace(/^git\+|\.git$/g, '')}/blob/${tag}/`;
console.log(notes.replace(/\]\((?![a-z][a-z+.-]*:|#|\/)(?:\.\/)?/gi, `](${files}`));
