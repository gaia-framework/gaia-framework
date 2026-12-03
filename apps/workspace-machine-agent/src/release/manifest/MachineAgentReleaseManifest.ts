export const RELEASE_MANIFEST_NAME = 'release-manifest.json';
export const RELEASE_ENTRYPOINT = 'apps/workspace-machine-agent/dist/index.js';
export const MAX_RELEASE_ENTRIES = 50_000;
export const MAX_RELEASE_FILE_BYTES = 67_108_864;
export const MAX_RELEASE_MANIFEST_BYTES = 16_777_216;

export type MachineReleaseEntry =
  | { kind: 'directory'; path: string; mode: number }
  | { kind: 'file'; path: string; mode: number; bytes: number; sha256: string }
  | { kind: 'symlink'; path: string; target: string };

export interface MachineAgentReleaseManifest {
  formatVersion: 1;
  protocolVersion: 1;
  agentStateVersion: 1;
  nodeMajor: 24;
  architecture: 'linux/amd64' | 'linux/arm64';
  sourceRevision: string;
  imageId: string;
  entrypoint: typeof RELEASE_ENTRYPOINT;
  entries: MachineReleaseEntry[];
}

/** Compatibility declarations do not authorize a migration or an activation. */
export function parseMachineAgentReleaseManifest(text: string): MachineAgentReleaseManifest {
  const value: unknown = JSON.parse(text);
  const record = object(value);
  fields(record, ['formatVersion', 'protocolVersion', 'agentStateVersion', 'nodeMajor', 'architecture', 'sourceRevision', 'imageId', 'entrypoint', 'entries']);
  compatibleDeclarations(record);
  const architecture = releaseArchitecture(record.architecture);
  const sourceRevision = matching(record.sourceRevision, /^[a-f0-9]{40}$/);
  const imageId = matching(record.imageId, /^sha256:[a-f0-9]{64}$/);
  const entries = releaseEntries(record.entries);

  return { formatVersion: 1, protocolVersion: 1, agentStateVersion: 1, nodeMajor: 24,
    architecture, sourceRevision, imageId, entrypoint: RELEASE_ENTRYPOINT, entries };
}

export function assertReleaseRelativePath(path: string): void {
  if (!path || path.length > 4096 || path.includes('\\') || path.includes('\0') || path.startsWith('/')
    || path.split('/').some(part => !part || part === '.' || part === '..') || path === RELEASE_MANIFEST_NAME) invalid();
}

function parseEntry(value: unknown): MachineReleaseEntry {
  const entry = object(value);
  if (typeof entry.path !== 'string') invalid();
  assertReleaseRelativePath(entry.path);
  if (entry.kind === 'symlink') return linkEntry(entry, entry.path);
  if (entry.kind === 'directory') {
    fields(entry, ['kind', 'path', 'mode']);
    return { kind: 'directory', path: entry.path, mode: mode(entry.mode) };
  }
  if (entry.kind !== 'file') invalid();

  return fileEntry(entry, entry.path);
}

function fileEntry(entry: Record<string, unknown>, path: string): MachineReleaseEntry {
  fields(entry, ['kind', 'path', 'mode', 'bytes', 'sha256']);
  if (!Number.isSafeInteger(entry.bytes) || Number(entry.bytes) < 0 || Number(entry.bytes) > MAX_RELEASE_FILE_BYTES) invalid();
  return { kind: 'file', path, mode: mode(entry.mode), bytes: Number(entry.bytes), sha256: matching(entry.sha256, /^[a-f0-9]{64}$/) };
}

function linkEntry(entry: Record<string, unknown>, path: string): MachineReleaseEntry {
  fields(entry, ['kind', 'path', 'target']);
  if (typeof entry.target !== 'string' || !entry.target || entry.target.length > 4096 || /[\\\0]/.test(entry.target) || entry.target.startsWith('/')) invalid();
  return { kind: 'symlink', path, target: entry.target };
}

function releaseEntries(value: unknown): MachineReleaseEntry[] {
  if (!Array.isArray(value) || value.length > MAX_RELEASE_ENTRIES) invalid();
  const entries = value.map(parseEntry), names = new Set(entries.map(entry => entry.path));
  if (names.size !== entries.length || !entries.some(entry => entry.path === RELEASE_ENTRYPOINT && entry.kind === 'file')) invalid();
  return entries;
}

function compatibleDeclarations(record: Record<string, unknown>): void {
  const expected = { formatVersion: 1, protocolVersion: 1, agentStateVersion: 1, nodeMajor: 24, entrypoint: RELEASE_ENTRYPOINT };
  if (Object.entries(expected).some(([key, value]) => record[key] !== value)) invalid();
}

function releaseArchitecture(value: unknown): MachineAgentReleaseManifest['architecture'] {
  if (value !== 'linux/amd64' && value !== 'linux/arm64') invalid();
  return value;
}

function matching(value: unknown, pattern: RegExp): string {
  if (typeof value !== 'string' || !pattern.test(value)) invalid();
  return value;
}

function mode(value: unknown): number {
  if (!Number.isInteger(value) || Number(value) < 0 || Number(value) > 0o777 || (Number(value) & 0o022)) invalid();
  return Number(value);
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function fields(value: Record<string, unknown>, expected: string[]): void {
  if (Object.keys(value).length !== expected.length || expected.some(key => !Object.hasOwn(value, key))) invalid();
}

function invalid(): never { throw new Error('Machine release manifest is invalid or incompatible'); }
