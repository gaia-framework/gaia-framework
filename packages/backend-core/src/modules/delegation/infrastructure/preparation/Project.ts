import { isDeepStrictEqual } from 'node:util';
import { JSON_SCHEMA, load } from 'js-yaml';
import { z } from 'zod';
import { record } from '../release/GitHub.js';
import type { LockName } from './IsolatedResolver.js';
import { PreparationBlocked, type Dependency } from './ManifestPatch.js';

const invalid = () =>
  new PreparationBlocked('Use unambiguous package manifests and a supported public-registry lockfile.');
const workspace = /^([\w-][\w.-]{0,99}|\*)$/;
const sections = ['dependencies', 'devDependencies', 'optionalDependencies'];
const entry = /^((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)$/i;
const range = /^(?:workspace:|npm:)?[0-9a-zA-Z~^*<>= .|+-]{1,214}$/;
const patternList = z.array(z.string().min(1).max(300)).max(64);

function yaml(text: string) {
  try {
    return record(load(text, { schema: JSON_SCHEMA, maxAliases: 0 }));
  } catch {
    throw invalid();
  }
}

export function parseLock(lock: LockName, text: string) {
  const data = yaml(text);
  if (lock === 'package-lock.json') {
    if (![2, 3].includes(Number(data.lockfileVersion)) || !isDeepStrictEqual(data, JSON.parse(text)))
      throw invalid();
  } else if (lock === 'pnpm-lock.yaml') {
    if (data.lockfileVersion !== '9.0' || !data.importers) throw invalid();
  } else if (![6, 8].includes(Number(record(data.__metadata).version))) throw invalid();
  if (text.includes('://127.0.0.1') || /_authToken|BEGIN [A-Z ]+PRIVATE KEY|:\/\/[^/\s]+@/i.test(text))
    throw new PreparationBlocked('Use a registry lockfile without embedded credentials.');
  return data;
}

export function manifest(text: string) {
  const project: unknown = JSON.parse(text);
  // Reject duplicate keys, including ambiguous declarations masked by JSON.parse.
  if (!isDeepStrictEqual(yaml(text), project)) throw invalid();
  return record(project);
}

export function workspaces(root: Record<string, unknown>, config?: string) {
  let patterns: unknown = root.workspaces ?? [];
  if (config !== undefined) {
    const pnpm = yaml(config);
    if (Object.keys(pnpm).some((name) => name !== 'packages')) throw invalid();
    patterns = pnpm.packages ?? [];
  } else if (!Array.isArray(patterns)) {
    patterns = record(patterns).packages;
  }
  const parsed = patternList.safeParse(patterns);
  if (!parsed.success) throw invalid();
  for (const path of parsed.data) {
    const segments = path.split('/');
    if (
      segments.length > 4 ||
      segments.some(
        (value) =>
          !workspace.test(value) || value.includes('..') || value.endsWith('.') || value === 'node_modules',
      )
    )
      throw new PreparationBlocked('Use explicit workspace paths or one star per directory segment.');
  }
  return parsed.data;
}

function ensureReferences(project: Record<string, unknown>) {
  for (const section of [...sections, 'peerDependencies']) {
    for (const [name, value] of Object.entries(record(project[section]))) {
      if (!entry.test(name) || name.length > 214 || typeof value !== 'string' || !range.test(value))
        throw new PreparationBlocked(
          'Resolution supports public package versions, ranges and local workspace references.',
        );
    }
  }
  if (project.pnpm || project.bundleDependencies || project.bundledDependencies)
    throw new PreparationBlocked(
      'Custom package manager policy or bundled packages require a separate review.',
    );
}

const fields = [
  'name',
  'version',
  'private',
  'license',
  ...sections,
  'peerDependencies',
  'peerDependenciesMeta',
  'engines',
  'workspaces',
  'os',
  'cpu',
  'libc',
  'bin',
  'overrides',
  'resolutions',
];

/** Never stage repository source, scripts, package manager selectors, plugins, credentials or RC files. */
export function solverManifest(project: Record<string, unknown>) {
  ensureReferences(project);
  const safe = Object.fromEntries(
    fields.filter((field) => Object.hasOwn(project, field)).map((field) => [field, project[field]]),
  );
  const policy = JSON.stringify([safe.overrides, safe.resolutions]);
  if (/file:|git\+|git:|http:|https:|patch:|portal:|exec:|link:|\\|\/\//i.test(policy))
    throw new PreparationBlocked('Only registry-based overrides are supported.');
  return JSON.stringify(safe);
}

export function updateManifest(original: string, targets: Dependency[]) {
  const project = manifest(original);
  const lines = original.split('\n');
  const declarations = targets.map(({ name, version, dist }) => {
    const matches = sections.filter((section) => Object.hasOwn(record(project[section]), name));
    if (matches.length !== 1 || Object.hasOwn(record(project.peerDependencies), name))
      throw new PreparationBlocked(
        'Choose a unique direct dependency in dependencies, devDependencies or optionalDependencies.',
      );
    const [section] = matches;
    const values = record(project[section]);
    const old = values[name];
    if (typeof old !== 'string' || !range.test(old) || old.includes(':'))
      throw new PreparationBlocked('Choose a direct public package version or range.');
    if (version !== old) replaceLine(lines, name, old, version);
    values[name] = version;
    return { name, version, section, specifier: version, expected: dist };
  });
  const after = lines.join('\n');
  if (!isDeepStrictEqual(project, JSON.parse(after))) throw invalid();
  const packageName = typeof project.name === 'string' ? project.name : undefined;
  return { after, project, declarations, packageName };
}

function replaceLine(lines: string[], name: string, previous: string, next: string) {
  let found = false;
  for (const [index, line] of lines.entries()) {
    const match = /^\s*"([^"]+)"\s*:\s*"([^"]+)"\s*,?$/.exec(line.trimEnd());
    if (!match || match[1] !== name || match[2] !== previous) continue;
    if (found) throw invalid();
    found = true;
    lines[index] = line.replace('"' + previous + '"', '"' + next + '"');
  }
  if (!found)
    throw new PreparationBlocked('Format each selected dependency on its own line for private review.');
}
