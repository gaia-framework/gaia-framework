import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { libraries, previousPublicVersion } from './packages.ts';
import { versionPattern } from './registry.ts';

const [tag, base] = process.argv.slice(2);
const repository = process.env.GITHUB_REPOSITORY;
if (!tag?.startsWith('v') || !versionPattern('latest').test(tag.slice(1)) || !base || !repository) {
  throw new Error('Usage: GITHUB_REPOSITORY=owner/repo node scripts/release/platform-notes.ts vX.Y.Z BASE');
}

const packages = libraries().map(pkg => ({ ...pkg, previous: previousPublicVersion(base, pkg) }));
// Put new and updated versions first so SDK consumers can quickly find what changed.
packages.sort((a, b) => Number(a.previous === a.version) - Number(b.previous === b.version) || a.name.localeCompare(b.name, 'en'));

const notes = [
  `## GAIA Platform ${tag}`, '',
  `Platform and execution runtime images use the tag \`${tag.slice(1)}\` when published.`, '',
  '### npm package versions', '',
  'Versions in this release compared with `main` immediately before the release merge.', '',
  '| Package | Previous version | Version in this release | Change |',
  '| --- | --- | --- | --- |',
];
for (const { file, name, version, previous } of packages) {
  const changelog = dirname(file) + '/CHANGELOG.md';
  const label = existsSync(changelog) ? `[\`${name}\`](https://github.com/${repository}/blob/${tag}/${changelog})` : `\`${name}\``;
  let change = 'New';
  if (previous !== undefined) change = previous === version ? 'Unchanged' : 'Updated';
  notes.push(`| ${label} | ${previous ?? '—'} | ${version} | ${change} |`);
}
console.log(notes.join('\n'));
