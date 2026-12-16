import { isDeepStrictEqual } from 'node:util';
import { applyPatch, createTwoFilesPatch, FILE_HEADERS_ONLY } from 'diff';
import { z } from 'zod';

export class PreparationBlocked extends Error {}

const incompatible = () =>
  new PreparationBlocked(
    'Choose a direct, exact npm pin in package.json and a matching v3 package-lock.json. Complex dependency changes require a separate build.',
  );
const unsupported = () =>
  new PreparationBlocked(
    'This package needs a separate dependency or install review. No private patch was created.',
  );
const badFormat = () =>
  new PreparationBlocked('Use unambiguous JSON with consistent formatting and no duplicate keys.');

type Fields = Record<string, unknown>;
const sections = ['dependencies', 'devDependencies'] as const;
const constraints = ['optionalDependencies', 'peerDependencies', 'peerDependenciesMeta'];
const hooks = ['preinstall', 'install', 'postinstall'];
const restricted = ['bin', 'os', 'cpu', 'libc', 'bundledDependencies', 'bundleDependencies', 'gypfile'];
const exact = /^\d{1,9}\.\d{1,9}\.\d{1,9}(?:-[\w.-]+)?$/;
const modifiers = z.object({
  license: z
    .string()
    .regex(/^[a-z0-9 .+()/-]{1,100}$/i)
    .optional(),
  engines: z
    .record(z.string().regex(/^[a-z0-9-]{1,30}$/i), z.string().regex(/^[a-z0-9 .~^>=<|*+-]{1,120}$/i))
    .optional(),
});
const currentLeaf = z.strictObject({
  version: z.string().regex(exact),
  resolved: z.string().optional(),
  integrity: z
    .string()
    .regex(/^sha(?:1|256|384|512)-[A-Za-z0-9+/]{27,86}={0,2}$/)
    .optional(),
  dev: z.boolean().optional(),
  ...modifiers.shape,
});

function fields(value: unknown): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw incompatible();
  return value as Fields;
}

function section(parent: Fields, name: string) {
  return Object.hasOwn(parent, name) ? fields(parent[name]) : {};
}

function checkDepth(value: unknown, depth = 0) {
  if (depth > 32) throw badFormat();
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) checkDepth(child, depth + 1);
  }
}

export function document(text: string) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const suffix = text.endsWith(eol) ? eol : '';
  const indent = /^\{(?:\r?\n)( {1,8}|\t)"/.exec(text)?.[1];
  const root = fields(JSON.parse(text));
  checkDepth(root);
  const format = () => JSON.stringify(root, null, indent).replaceAll('\n', eol) + suffix;
  // Byte-for-byte round trip excludes duplicate keys, lossy number conversions and accidental reformatting.
  if (format() !== text) throw badFormat();
  return { root, format, compact: !indent };
}

function rootPin(manifest: Fields, lockRoot: Fields, name: string) {
  for (const key of ['name', 'version', ...sections, ...constraints]) {
    if (!isDeepStrictEqual(manifest[key], lockRoot[key])) throw incompatible();
  }
  if (
    'workspaces' in manifest ||
    'overrides' in manifest ||
    'bundleDependencies' in manifest ||
    'bundledDependencies' in manifest
  )
    throw incompatible();
  if (constraints.some((key) => Object.hasOwn(section(manifest, key), name))) throw incompatible();
  const matches = sections.filter((key) => Object.hasOwn(section(manifest, key), name));
  if (matches.length !== 1) throw incompatible();
  return matches[0];
}

function checkGraph(packages: Fields, name: string) {
  const target = 'node_modules/' + name;
  for (const [path, value] of Object.entries(packages)) {
    const row = fields(value);
    if (path.endsWith('/' + target) || path.startsWith(target + '/') || row.link) throw incompatible();
    if (!path) continue;
    for (const key of ['dependencies', ...constraints]) {
      if (Object.hasOwn(section(row, key), name)) throw incompatible();
    }
  }
}

function newLeaf(published: Fields) {
  const complex = [...restricted, ...constraints, 'dependencies'].some((key) => key in published);
  const scripts = section(published, 'scripts');
  if (
    complex ||
    published._hasShrinkwrap ||
    section(published, 'directories').bin ||
    hooks.some((hook) => hook in scripts)
  )
    throw unsupported();
  const metadata = modifiers.safeParse(published);
  if (!metadata.success) throw unsupported();
  return metadata.data;
}

function diff(path: string, before: string, after: string) {
  const text = createTwoFilesPatch('a/' + path, 'b/' + path, before, after, undefined, undefined, {
    headerOptions: FILE_HEADERS_ONLY,
    context: 1,
    maxEditLength: 100,
  });
  if (!text || applyPatch(before, text, { autoConvertLineEndings: false }) !== after) throw badFormat();
  return text;
}

export type Dependency = Fields & {
  name: string;
  version: string;
  dist: { tarball: string; integrity: string };
};

function onlyKeys(value: Fields, allowed: string[]) {
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    throw new PreparationBlocked(
      'Format these JSON files on separate lines to keep unrelated fields out of the diff.',
    );
}

// A line-based patch of compact JSON would expose the entire file, including any unrelated settings.
function narrowLines(
  manifest: ReturnType<typeof document>,
  lock: ReturnType<typeof document>,
  group: string,
  name: string,
) {
  const fieldsAllowed = ['name', 'version', group];
  if (manifest.compact) {
    onlyKeys(manifest.root, [...fieldsAllowed, 'private']);
    onlyKeys(section(manifest.root, group), [name]);
  }
  if (lock.compact) {
    onlyKeys(lock.root, ['name', 'version', 'lockfileVersion', 'requires', 'packages']);
    const packages = fields(lock.root.packages);
    onlyKeys(packages, ['', 'node_modules/' + name]);
    onlyKeys(fields(packages['']), fieldsAllowed);
    onlyKeys(section(fields(packages['']), group), [name]);
  }
}

function previousLeaf(packages: Fields, published: Dependency) {
  const entry = currentLeaf.safeParse(packages['node_modules/' + published.name]);
  if (!entry.success) throw incompatible();
  const { version, resolved } = entry.data;
  const filename = published.name.slice(published.name.lastIndexOf('/') + 1);
  const expected = 'https://registry.npmjs.org/' + published.name + '/-/' + filename + '-' + version + '.tgz';
  if (resolved && resolved !== expected) throw unsupported();
  if (version === published.version) throw new PreparationBlocked('The requested version is already pinned.');
  return entry.data;
}

/** The private workspace is an isolated, per-request pair of in-memory JSON files. It has no executable input. */
export function manifestPatch(snapshot: { manifest: string; lock: string }, published: Dependency) {
  const manifest = document(snapshot.manifest);
  const lock = document(snapshot.lock);
  if (lock.root.lockfileVersion !== 3 || 'dependencies' in lock.root) throw incompatible();
  const packages = fields(lock.root.packages);
  const root = fields(packages['']);
  const { name, version, dist } = published;
  const key = 'node_modules/' + name;
  const group = rootPin(manifest.root, root, name);
  const entry = previousLeaf(packages, published);
  if (entry.version !== section(manifest.root, group)[name]) throw incompatible();
  if (!!entry.dev !== (group === 'devDependencies')) throw incompatible();
  narrowLines(manifest, lock, group, name);
  checkGraph(packages, name);

  const metadata = newLeaf(published);
  section(manifest.root, group)[name] = version;
  section(root, group)[name] = version;
  packages[key] = {
    version,
    resolved: dist.tarball,
    integrity: dist.integrity,
    ...(entry.dev ? { dev: true } : {}),
    ...metadata,
  };

  const patch =
    diff('package.json', snapshot.manifest, manifest.format()) +
    diff('package-lock.json', snapshot.lock, lock.format());
  if (Buffer.byteLength(patch) > 16_384 || /[\u2028-\u202e\u2066-\u2069]/u.test(patch))
    throw new PreparationBlocked('The diff exceeds private review limits.');
  return {
    from: entry.version,
    patch,
    changes: [
      { path: 'package.json', before: snapshot.manifest, after: manifest.format() },
      { path: 'package-lock.json', before: snapshot.lock, after: lock.format() },
    ],
  };
}
