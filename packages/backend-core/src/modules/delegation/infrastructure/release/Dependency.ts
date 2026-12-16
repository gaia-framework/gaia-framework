import { createHash } from 'node:crypto';
import { JSON_SCHEMA, load } from 'js-yaml';
import { z } from 'zod';
import { compareDeclarations } from '../../../proactive-intelligence/domain/continuity/Tracking.js';
import type { ReleaseGate } from '../../domain/ReleaseGate.js';
import {
  type Entry,
  type Read,
  type Result,
  contents,
  record,
  sha,
  supported,
  tree,
  unsupported,
  unverified,
  verified,
} from './GitHub.js';

type Target = Extract<ReleaseGate, { kind: 'dependency' }>;
interface Declaration extends Target {
  section: string;
  specifier: string;
  packageName?: string;
  expected?: { integrity: string; tarball: string };
}
type Dictionary = Record<string, unknown>;
const sections = ['dependencies', 'devDependencies', 'optionalDependencies'];
const revision = z.object({ sha, tree: z.object({ sha }) });
const directory = tree.extend({ sha });

async function directoryAt(read: Read, id: string) {
  const result = await read('/git/trees/' + id, directory);
  if (result.sha !== id || new Set(result.tree.map((file) => file.path)).size !== result.tree.length)
    throw unsupported();
  return result.tree;
}

async function workspaceAt(read: Read, root: Entry[], path: string) {
  if (path === '.') return root;
  let current = root;
  for (const part of path.split('/')) {
    const next = current.find((entry) => entry.path === part);
    if (next?.mode !== '040000') return [];
    current = await directoryAt(read, next.sha);
  }
  return current;
}

async function verifiedText(read: Read, file: Entry) {
  const text = await contents(read, file);
  // Reconstruct the Git object ID. Also rejects malformed UTF-8 and incomplete responses.
  const digest = createHash('sha1')
    .update('blob ' + file.size + '\0')
    .update(text)
    .digest('hex');
  if (digest !== file.sha) throw unsupported();
  return text;
}

function request(target: Target, manifest: Dictionary): Declaration | undefined {
  const declarations = sections.filter((section) => Object.hasOwn(record(manifest[section]), target.name));
  if (declarations.length !== 1) return;
  const [section] = declarations;
  const specifier = record(manifest[section])[target.name];
  if (typeof specifier !== 'string') return;
  const match = compareDeclarations([specifier], target.version);
  if (match !== 'pinned' && match !== 'allows') return;
  const packageName = typeof manifest.name === 'string' ? manifest.name : undefined;
  return { ...target, section, specifier, packageName };
}

function npmPin(lock: Dictionary, { workspace, name, section, specifier, version, expected }: Declaration) {
  if (lock.lockfileVersion !== 2 && lock.lockfileVersion !== 3) return false;
  const packages = record(lock.packages);
  const key = workspace === '.' ? '' : workspace;
  const importer = record(packages[key]);
  if (record(importer[section])[name] !== specifier) return false;

  // A hoisted copy can satisfy an importer only when no nearer copy shadows it.
  const parts = key ? key.split('/') : [];
  for (let index = parts.length; index >= 0; index--) {
    const path = [...parts.slice(0, index), 'node_modules', name].join('/');
    if (!Object.hasOwn(packages, path)) continue;
    const resolved = record(packages[path]);
    return (
      !resolved.link &&
      resolved.version === version &&
      (!expected || (resolved.integrity === expected.integrity && resolved.resolved === expected.tarball)) &&
      (resolved.name === undefined || resolved.name === name)
    );
  }
  return false;
}

function unnamedRoot(lock: Dictionary, workspace: string) {
  if (workspace !== '.') return;
  const generated = Object.keys(lock).filter((key) => /^root-workspace-[a-f0-9]+@workspace:\.$/.test(key));
  if (generated.length === 1) return generated[0];
}

function yarnPin(lock: Dictionary, { workspace, name, specifier, version, packageName }: Declaration) {
  if (!Object.hasOwn(lock, '__metadata')) return false;
  const descriptors = Object.entries(lock);
  const root = packageName ? packageName + '@workspace:' + workspace : unnamedRoot(lock, workspace);
  if (!root) return false;
  const owners = descriptors.filter(([key]) => key.split(', ').includes(root));
  if (owners.length !== 1) return false;
  const importer = record(owners[0][1]);
  if (importer.resolution !== root || record(importer.dependencies)[name] !== 'npm:' + specifier)
    return false;

  const matches = descriptors.filter(([key]) => key.split(', ').includes(name + '@npm:' + specifier));
  if (matches.length !== 1) return false;
  const value = record(matches[0][1]);
  return value.version === version && value.resolution === name + '@npm:' + version;
}

function pnpmPin(lock: Dictionary, { workspace, name, section, specifier, version, expected }: Declaration) {
  if (String(lock.lockfileVersion) !== '9.0') return false;
  const importer = record(record(lock.importers)[workspace]);
  const pin = record(record(importer[section])[name]);
  if (pin.specifier !== specifier || typeof pin.version !== 'string') return false;
  if (pin.version.split('(')[0] !== version) return false;
  const row = record(record(lock.packages)[name + '@' + version]);
  const resolution = record(row.resolution);
  return (
    (!expected ||
      (resolution.integrity === expected.integrity &&
        (resolution.tarball === undefined || resolution.tarball === expected.tarball))) &&
    Object.hasOwn(record(lock.packages), name + '@' + version) &&
    Object.hasOwn(record(lock.snapshots), name + '@' + pin.version)
  );
}

/** Reuse the same nearest-install and importer checks for freshly staged dependency patches. */
export function verifiesPatchLock(path: string, lock: Dictionary, declaration: Declaration) {
  if (path === 'package-lock.json') return npmPin(lock, declaration);
  return path === 'yarn.lock' ? yarnPin(lock, declaration) : pnpmPin(lock, declaration);
}

function resolves(path: string, text: string, declaration: Declaration) {
  const lock =
    path === 'package-lock.json' ? JSON.parse(text) : load(text, { schema: JSON_SCHEMA, maxAliases: 0 });
  return verifiesPatchLock(path, record(lock), declaration);
}

export async function dependency(target: Target, read: Read): Promise<Result> {
  const git = await read('/git/commits/' + target.commit, revision);
  if (git.sha !== target.commit) throw unsupported();
  const root = await directoryAt(read, git.tree.sha);
  const locks = root.filter((entry) => supported.has(entry.path));
  if (locks.length !== 1) return unverified('Choose a commit with one supported root lockfile.');
  const files = await workspaceAt(read, root, target.workspace);
  if (target.workspace !== '.' && files.some((entry) => supported.has(entry.path)))
    return unverified('Nested lockfiles are ambiguous. Check the installation in an isolated workspace.');
  const manifest = files.find((entry) => entry.path === 'package.json');
  if (!manifest) return unverified('Check the workspace path and package manifest at this commit.');
  const body = await verifiedText(read, manifest);
  const lock = await verifiedText(read, locks[0]);
  try {
    const declaration = request(target, record(JSON.parse(body)));
    if (!declaration)
      return unverified(
        'Choose one direct dependency with an exact version or a compatible stable ^ or ~ range.',
      );
    if (!resolves(locks[0].path, lock, declaration))
      return unverified(
        'The workspace declaration and root lockfile must agree on the requested package and version.',
      );
  } catch {
    return unverified('Check the package manifest and lockfile syntax at the selected commit.');
  }
  return verified(
    'Manifest ' +
      manifest.sha +
      ' and ' +
      locks[0].path +
      ' ' +
      locks[0].sha +
      ' agree on the requested dependency at ' +
      target.commit +
      '. Build verification is separate.',
  );
}
