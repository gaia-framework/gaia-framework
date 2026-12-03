import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertDependencyRanges, assertEntryPoints, type PackageManifest } from './archive.ts';
import { type ReleasePackage, versionPattern } from './registry.ts';

export const artifacts = 'artifacts/npm';
export const yarn = (...args: string[]) => execFileSync(process.execPath, ['.yarn/releases/yarn-4.12.0.cjs', ...args], { stdio: 'inherit' });
// Release jobs run on Ubuntu. Local rehearsals also support the native Windows and macOS tools.
const gitBinary = process.platform === 'win32' ? join(process.env.ProgramFiles ?? 'C:/Program Files', 'Git/cmd/git.exe') : '/usr/bin/git';
const tarBinary = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:/Windows', 'System32/tar.exe') : '/usr/bin/tar';
export const git = (...args: string[]) => execFileSync(gitBinary, args, { encoding: 'utf8' }).trim();
export const integrity = (file: string) => 'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64');

export function readPackedManifest(path: string, name: string, version: string): PackageManifest {
  const packed = JSON.parse(execFileSync(tarBinary, ['-xOzf', path, 'package/package.json'], { encoding: 'utf8' }));
  if (packed.name !== name || packed.version !== version || packed.private) throw new Error('Incorrect packed identity: ' + name);
  return packed;
}

// The device CLI copies this source tree into its published project templates.
export const bundledDirectories: Record<string, string[]> = {
  '@gaia-framework/device-runtime-cli': ['firmware/gaia-embedded-device-kit/src/'],
};

export const packageInputs = ['packages', 'package.json', ':(glob)apps/*/package.json', ':(glob)examples/*/package.json',
  'yarn.lock', '.yarnrc.yml', '.yarn', '.changeset', ...Object.values(bundledDirectories).flat()];

export function libraries() {
  return readdirSync('packages').flatMap(directory => {
    const file = `packages/${directory}/package.json`;
    if (!existsSync(file)) return [];
    const { name, version, private: internal } = JSON.parse(readFileSync(file, 'utf8'));
    if (internal) return [];
    if (name !== '@gaia-framework/' + directory) throw new Error('Unexpected public package name in ' + file);
    return [{ file, name: String(name), version: String(version) }];
  });
}

function dependencyOrder(archives: { entry: ReleasePackage; dependencies: string[] }[]): ReleasePackage[] {
  const pending = new Map(archives.map(archive => [archive.entry.name, archive]));
  const ordered: ReleasePackage[] = [];
  while (pending.size) {
    const next = Array.from(pending.values()).find(archive => archive.dependencies.every(name => !pending.has(name)));
    if (!next) throw new Error('Circular runtime dependencies in release: ' + [...pending.keys()].join(', '));
    ordered.push(next.entry);
    pending.delete(next.entry.name);
  }
  return ordered;
}

export function previousPublicVersion(base: string, pkg: { file: string; name: string }): string | undefined {
  if (!git('ls-tree', base, '--', pkg.file)) return undefined;
  const previous = JSON.parse(git('show', base + ':' + pkg.file));
  return !previous.private && previous.name === pkg.name ? previous.version : undefined;
}

export function pack(base: string, channel: string) {
  const changed = libraries().filter(pkg => previousPublicVersion(base, pkg) !== pkg.version);
  const expected = versionPattern(channel);
  if (changed.some(pkg => !expected.test(pkg.version))) throw new Error('Unexpected package version for ' + channel);
  mkdirSync(artifacts, { recursive: true });
  // A local rehearsal or a retry can reuse the output directory for another version.
  for (const file of readdirSync(artifacts)) {
    if (file === 'manifest.json' || file.endsWith('.tgz')) unlinkSync(resolve(artifacts, file));
  }
  if (changed.length) yarn('workspaces', 'foreach', '-R', '--topological-dev', ...changed.flatMap(pkg => ['--from', pkg.name]), 'run', 'build');
  const archives = changed.map(({ name, version }) => {
    const filename = name.split('/')[1] + '-' + version + '.tgz';
    const path = artifacts + '/' + filename;
    yarn('workspace', name, 'pack', '--out', resolve(path));
    const packed = readPackedManifest(path, name, version);
    const listing = execFileSync(tarBinary, ['-tzf', path], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    const files = new Set(listing.trim().split(/\r?\n/).map(file => file.replace(/^package\//, '')));
    assertEntryPoints(packed, files);
    assertDependencyRanges(packed);
    const dependencies = Object.keys({ ...packed.dependencies, ...packed.optionalDependencies, ...packed.peerDependencies });
    return { entry: { name, version, filename, integrity: integrity(path) }, dependencies };
  });
  const packages = dependencyOrder(archives);
  writeFileSync(artifacts + '/manifest.json', JSON.stringify({ revision: git('rev-parse', 'HEAD'), channel, packages }, null, 2) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [base, channel] = process.argv.slice(2);
  if (!base || !['rc', 'latest'].includes(channel)) throw new Error('Usage: packages.ts BASE rc|latest');
  pack(base, channel);
}
