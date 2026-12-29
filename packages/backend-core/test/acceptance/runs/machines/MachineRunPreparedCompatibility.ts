import { constants, type Stats } from 'node:fs';
import { lstat, open, realpath, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PreparedMachineRunReference } from './MachineRunPreparedEnvironment.ts';
import type { MachineRunEnvironmentSources } from './MachineRunEnvironment.ts';

export interface PreparedReaderPublicReference { path: string; sha256: string; bytes: number }
/** Trusted outer expected input must independently bind BOTH references before importing this owner.
 * Never obtain this authority from a candidate/backend/workspace document. */
export interface RootPreparedReaderAuthority {
  compatibility: PreparedReaderPublicReference;
  executionSources: { reader: PreparedReaderPublicReference; compatibility: PreparedReaderPublicReference };
}
export interface CompatibleInspection {
  environment: Readonly<Record<string, string>>;
  directories: readonly { path: string; identity: readonly string[] }[];
}
export interface PreparedProducerSources extends MachineRunEnvironmentSources { preparation: string }
export interface PreparedReaderContext { historicalSources: PreparedProducerSources; inspection: CompatibleInspection }
interface ReaderExecution {
  readerPath: string; helperPath: string; currentSources: MachineRunEnvironmentSources;
}
interface PublicReadPorts {
  read: (reference: PreparedReaderPublicReference) => Promise<Buffer>;
  names: (path: string) => Promise<string[]>;
  inspect: (path: string) => Promise<readonly string[]>;
}
type ObjectRecord = Record<string, unknown>;
const SOURCE_NAMES = ['template', 'builder', 'authFactory', 'preparation'] as const;
const SOURCE_FILES = {
  template: 'config.yaml', builder: 'MachineRunEnvironment.ts',
  authFactory: 'acceptanceAuthEnvironment.ts', preparation: 'MachineRunPreparedEnvironment.ts'
} as const;
const SCAFFOLD = ['', 'profile', 'profile/AppData', 'profile/AppData/Local', 'profile/AppData/Roaming', 'temp'];
const MAX_BYTES = 1_048_576;
const digest = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const json = (value: unknown): Buffer => Buffer.from(JSON.stringify(value) + '\n');
const helperPath = fileURLToPath(import.meta.url);
function unavailable(): never { throw new Error('Prepared machine run compatibility authority is unavailable'); }

function same(left: unknown, right: unknown): void { if (JSON.stringify(left) !== JSON.stringify(right)) unavailable(); }

function object(value: unknown, names: readonly string[]): ObjectRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) unavailable();
  const item = value as ObjectRecord;
  same(Object.keys(item).sort((left, right) => Number(left > right) - Number(left < right)), [...names].sort((left, right) => Number(left > right) - Number(left < right)));
  return item;
}

function publicReference(value: unknown, path: string): PreparedReaderPublicReference {
  const item = object(value, ['path', 'sha256', 'bytes']);
  if (item.path !== path || typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256)
    || typeof item.bytes !== 'number' || !Number.isSafeInteger(item.bytes) || item.bytes < 1 || item.bytes > MAX_BYTES) unavailable();
  return { path, sha256: item.sha256, bytes: item.bytes };
}

async function checkedRead(row: PreparedReaderPublicReference, ports: PublicReadPorts): Promise<Buffer> {
  const bytes = await ports.read(row);
  if (!Buffer.isBuffer(bytes) || bytes.length !== row.bytes || digest(bytes) !== row.sha256) unavailable();
  return bytes;
}

async function publicRecord(row: PreparedReaderPublicReference, ports: PublicReadPorts): Promise<ObjectRecord> {
  const bytes = await checkedRead(row, ports), value: unknown = JSON.parse(bytes.toString('utf8'));
  if (!json(value).equals(bytes) || !value || typeof value !== 'object' || Array.isArray(value)) unavailable();
  return value as ObjectRecord;
}

function normalizedAuthority(reference: PreparedMachineRunReference, value: RootPreparedReaderAuthority,
  execution: ReaderExecution): RootPreparedReaderAuthority {
  const root = win32.dirname(win32.dirname(reference.directory));
  const authority = object(value, ['compatibility', 'executionSources']);
  const sources = object(authority.executionSources, ['reader', 'compatibility']);
  return {
    compatibility: publicReference(authority.compatibility, win32.join(root, 'reviewed-prepared-reader-compatibility.json')),
    executionSources: {
      reader: publicReference(sources.reader, execution.readerPath),
      compatibility: publicReference(sources.compatibility, execution.helperPath)
    }
  };
}

function directoryIdentityValues(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length !== 2) unavailable();
  const values: unknown[] = value;
  return Object.freeze(values.map(entry => {
    if (typeof entry !== 'string' || !/^[1-9]\d*$/.test(entry)) unavailable();
    return entry;
  }));
}

function inspectionContext(value: unknown, reference: Pick<PreparedMachineRunReference, 'directory'>): CompatibleInspection {
  const item = object(value, ['workspaceId', 'directory', 'directories', 'environment']);
  if (typeof item.workspaceId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(item.workspaceId)) unavailable();
  const directory = win32.join(win32.dirname(reference.directory), 'runtime-workspaces', item.workspaceId, 'inspection');
  if (item.directory !== directory || !Array.isArray(item.directories) || item.directories.length !== SCAFFOLD.length) unavailable();
  const directories = item.directories.map((raw: unknown, index: number) => {
    const row = object(raw, ['path', 'identity']);
    if (typeof row.path !== 'string' || row.path !== win32.join(directory, SCAFFOLD[index])) unavailable();
    return Object.freeze({ path: row.path, identity: directoryIdentityValues(row.identity) });
  });
  const environment = inspectionEnvironment(directory);
  const actual = object(item.environment, Object.keys(environment));
  for (const [name, expected] of Object.entries(environment)) if (actual[name] !== expected) unavailable();

  return Object.freeze({ environment: Object.freeze(environment), directories: Object.freeze(directories) });
}
/** Fixed Windows tool context for explicit preparation/cold-load APIs. No arbitrary environment input.
 * The caller supplies identities of the six already-created directories; the owner re-observes them. */
export interface PreparedWindowsInspectionInput {
  workspaceId: string;
  directories: readonly { path: string; identity: readonly string[] }[];
}

export function preparedWindowsInspection(directory: string, value: unknown): CompatibleInspection {
  if (win32.resolve(directory) !== directory || !/^E:\\/.test(directory)) unavailable();
  const item = object(value, ['workspaceId', 'directories']);
  if (typeof item.workspaceId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(item.workspaceId)) unavailable();
  const root = win32.join(win32.dirname(directory), 'runtime-workspaces', item.workspaceId, 'inspection');
  return inspectionContext({ ...item, directory: root, environment: inspectionEnvironment(root) }, { directory });
}

function inspectionEnvironment(directory: string): Record<string, string> {
  const profile = win32.join(directory, 'profile'), temp = win32.join(directory, 'temp');
  const environment = {
    SystemRoot: String.raw`C:\Windows`, WINDIR: String.raw`C:\Windows`, PATH: String.raw`C:\Windows\System32`,
    HOME: profile, USERPROFILE: profile, HOMEDRIVE: 'E:', HOMEPATH: profile.slice(2),
    APPDATA: win32.join(profile, 'AppData', 'Roaming'), LOCALAPPDATA: win32.join(profile, 'AppData', 'Local'),
    TEMP: temp, TMP: temp, PSModulePath: String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\Modules`
  };
  return environment;
}

async function producerSources(document: ObjectRecord, reference: PreparedMachineRunReference,
  execution: ReaderExecution, ports: PublicReadPorts): Promise<PreparedProducerSources> {
  const sources = object(document.producerSources, SOURCE_NAMES);
  const root = win32.join(win32.dirname(win32.dirname(reference.directory)), 'retained-prepared-producer-source');
  same((await ports.names(root)).sort((left, right) => Number(left > right) - Number(left < right)), Object.values(SOURCE_FILES).sort((left, right) => Number(left > right) - Number(left < right)));
  const values: Record<string, string> = {};
  for (const name of SOURCE_NAMES) {
    const row = publicReference(sources[name], win32.join(root, SOURCE_FILES[name]));
    values[name] = digest(await checkedRead(row, ports));
  }
  for (const name of ['template', 'builder', 'authFactory'] as const) if (values[name] !== execution.currentSources[name]) unavailable();

  return Object.freeze({ template: values.template, builder: values.builder, authFactory: values.authFactory, preparation: values.preparation });
}

/** Public-only reads and source validation precede every compatible private-body read.
 * The optional ports exist for finite owner tests; the owning TS entrypoint always uses the real defaults. */
export async function readRootPreparedReaderAuthority(reference: PreparedMachineRunReference,
  supplied: RootPreparedReaderAuthority, execution: ReaderExecution,
  overrides: Partial<PublicReadPorts> = {}): Promise<PreparedReaderContext> {
  const ports: PublicReadPorts = { read: readPublic, names: readdir, inspect: directoryIdentity, ...overrides };
  const authority = normalizedAuthority(reference, supplied, execution);
  await checkedRead(authority.executionSources.reader, ports);
  await checkedRead(authority.executionSources.compatibility, ports);
  const document = object(await publicRecord(authority.compatibility, ports),
    ['version', 'kind', 'reference', 'producerSources', 'successor', 'inspection']);
  if (document.version !== 1 || document.kind !== 'ROOT_REVIEWED_PREPARED_MACHINE_RUN_COMPATIBILITY') unavailable();
  same(document.reference, reference);
  same(object(document.successor, ['version', 'entrypoint', 'readerPath', 'helperPath']),
    { version: 1, entrypoint: 'loadCompatiblePreparedMachineRunEnvironment', readerPath: execution.readerPath, helperPath: execution.helperPath });
  const inspection = inspectionContext(document.inspection, reference);
  const historicalSources = await producerSources(document, reference, execution, ports);
  await verifyCompatibleInspection(inspection, ports.inspect);

  return Object.freeze({ historicalSources, inspection });
}

/** Used by the actual new-path ACL spawn; legacy minimal environment is not an input or fallback. */
export function preparedReaderWindowsChildEnvironment(inspection: CompatibleInspection,
  path: string, create: boolean): Record<string, string> {
  return {
    ...inspection.environment, GAIA_MACHINE_RUN_PRIVATE_PATH: path,
    GAIA_MACHINE_RUN_PRIVATE_CREATE: String(create)
  };
}

export async function verifyCompatibleInspection(inspection: CompatibleInspection,
  inspect: PublicReadPorts['inspect'] = directoryIdentity): Promise<void> {
  for (const row of inspection.directories) same(await inspect(row.path), row.identity);
}

export function preparedReaderExecution(readerPath: string, currentSources: MachineRunEnvironmentSources): ReaderExecution {
  return { readerPath, helperPath, currentSources };
}

async function canonicalAncestors(directory: string): Promise<void> {
  const value = await lstat(directory);
  if (!value.isDirectory() || value.isSymbolicLink() || (await realpath(directory)).toLowerCase() !== resolve(directory).toLowerCase()) unavailable();
  const parent = dirname(directory);
  if (parent !== directory) await canonicalAncestors(parent);
}

async function directoryIdentity(path: string): Promise<readonly string[]> {
  await canonicalAncestors(path);
  const info = await lstat(path, { bigint: true });
  return [String(info.dev), String(info.ino)];
}

function fileIdentity(info: Stats): readonly (number | bigint)[] {
  return [info.dev, info.ino, info.size, info.nlink, info.mtimeMs, info.ctimeMs];
}

async function readPublic(reference: PreparedReaderPublicReference): Promise<Buffer> {
  const path = reference.path;
  await canonicalAncestors(dirname(path));
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size !== reference.bytes) unavailable();
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    same(fileIdentity(await file.stat()), fileIdentity(before));
    const bytes = Buffer.alloc(reference.bytes + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const value = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!value.bytesRead) {
        break;
      }
      offset += value.bytesRead;
    }
    same(offset, reference.bytes);
    same(fileIdentity(await file.stat()), fileIdentity(before));
    same(fileIdentity(await lstat(path)), fileIdentity(before));
    return bytes.subarray(0, offset);
  } finally { await file.close(); }
}
