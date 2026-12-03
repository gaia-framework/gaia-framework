import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { artifacts, integrity, readPackedManifest } from './packages.ts';
import { publicationTag, versionPattern, type ReleasePackage } from './registry.ts';

const { revision, channel, packages } = JSON.parse(readFileSync(artifacts + '/manifest.json', 'utf8')) as { revision: string; channel: string; packages: ReleasePackage[] };
const apply = process.argv[2] === '--publish';
if (!['--dry-run', '--publish'].includes(process.argv[2]) || !['latest', 'rc'].includes(channel)) throw new Error('Invalid publish mode or channel');
if (apply && process.env.PUBLISH_TO_NPM !== 'true') {
  throw new Error('Official npm publishing is disabled');
}
// npm accepts provenance only from public source repositories, so a private repository publishes without it.
const repositoryPrivate = process.env.REPOSITORY_PRIVATE;
if (apply && repositoryPrivate !== 'true' && repositoryPrivate !== 'false') {
  throw new Error('REPOSITORY_PRIVATE must be true or false when publishing');
}
const provenance = repositoryPrivate === 'false' ? '--provenance' : '--no-provenance';
const [expectedChannel, expectedRevision] = process.argv.slice(3);
const verifySource = apply || expectedChannel !== undefined || expectedRevision !== undefined;
if (verifySource && (channel !== expectedChannel || !/^[0-9a-f]{40}$/.test(expectedRevision ?? '') || revision !== expectedRevision)) {
  throw new Error('Package artifact does not match the expected release channel and revision.');
}

const registry = 'https://registry.npmjs.org';
async function verifyPackage(pkg: ReleasePackage) {
  const slug = pkg.name.replace(/^@gaia-framework\//, '');
  if (!/^@gaia-framework\/[a-z0-9-]+$/.test(pkg.name) || !versionPattern(channel).test(pkg.version) || pkg.filename !== slug + '-' + pkg.version + '.tgz') {
    throw new Error('Invalid release manifest entry: ' + pkg.name);
  }
  const file = resolve(artifacts, pkg.filename);
  if (integrity(file) !== pkg.integrity) throw new Error('Package checksum mismatch: ' + pkg.name);
  readPackedManifest(file, pkg.name, pkg.version);
  if (!apply) return { file, tag: channel };
  const response = await fetch(registry + '/' + encodeURIComponent(pkg.name), {
    headers: { Accept: 'application/vnd.npm.install-v1+json', 'Cache-Control': 'no-cache' },
  });
  if (response.status === 404) return { file, tag: channel };
  if (!response.ok) throw new Error('Registry lookup failed: ' + response.status);
  const tag = publicationTag(pkg, channel, await response.json());
  if (tag) return { file, tag };
  console.log('Already published identical ' + pkg.name + '@' + pkg.version);
  return undefined;
}

// Preflight the entire release before the first write. On retry, publish only missing versions.
const publications = await Promise.all(packages.map(verifyPackage));
// npm CLI exchanges the GitHub OIDC token. Yarn builds and packs the workspaces.
const npm = process.platform === 'win32' ? [process.execPath, join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')] : ['npm'];
for (const publication of publications) {
  if (!publication) continue;
  const { file, tag } = publication;
  execFileSync(npm[0], [...npm.slice(1), 'publish', file, '--registry', registry, '--access', 'public', '--tag', tag, '--ignore-scripts', apply ? provenance : '--dry-run'],{ stdio: 'inherit' });
}
