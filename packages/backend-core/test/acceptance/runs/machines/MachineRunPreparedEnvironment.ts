import { constants, type Stats } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readRootPreparedReaderAuthority, preparedReaderExecution, preparedWindowsInspection, verifyCompatibleInspection, preparedReaderWindowsChildEnvironment,
  type CompatibleInspection, type PreparedWindowsInspectionInput, type PreparedReaderContext, type RootPreparedReaderAuthority } from './MachineRunPreparedCompatibility.ts';
import type { FileHandle } from 'node:fs/promises';
import {
  createMachineRunConfiguration, machineRunEnvironmentSources, verifyMachineRunConfiguration,
  type MachineRunConfiguration, type MachineRunEnvironmentInput,
} from './MachineRunEnvironment.ts';

export interface MachineRunPreparationAuthority { operationId: string; sourceRevision: string }
export interface PreparedMachineRunReference extends MachineRunPreparationAuthority {
  directory: string; receiptSha256: string;
}
export interface LoadedMachineRunConfiguration extends MachineRunConfiguration { reference: PreparedMachineRunReference }
type JsonObject = Record<string, unknown>;
type Sources = Awaited<ReturnType<typeof sources>>;
const FILES = ['machine-run-preparation.json', 'machine-run-environment.private.json', 'config.yaml', 'machine-run-prepared.json'] as const;
const MAX_BYTES = 1_048_576;
const runFile = promisify(execFile);
const INFRASTRUCTURE = {
  DATABASE_TYPE: 'pg', POSTGRES_DATABASE_URL: '127.0.0.1', POSTGRES_USER: 'gaia_acceptance',
  POSTGRES_DATABASE_SSL_ENABLED: 'false', REDIS_ENABLED: 'true', REDIS_PASSWORD: '', REDIS_MODE: 'standalone',
  QUEUE_PROVIDER: 'bullmq', RUNS_QUEUE_ENABLED: 'true', RUNS_RECOVERY_QUEUE_ENABLED: 'true',
  GAIA_DEPLOYMENT_MODE: 'standalone', GAIA_PROCESS_ROLE: 'combined', GAIA_ROUTING_PROVIDER: 'redis',
  GAIA_RATE_LIMIT_PROVIDER: 'memory', GAIA_AUTONOMOUS_SOAK_ACCEPTANCE: 'true',
} as const;
const INFRA_NAMES = [...Object.keys(INFRASTRUCTURE), 'POSTGRES_PORT', 'POSTGRES_PASSWORD', 'POSTGRES_DATABASE_NAME', 'DATABASE_MIGRATIONS_MODE', 'REDIS_URL'];

/** New, separately owned fixtures only. Directory must not exist. Failure retains every partial.
 * The returned reference must be retained by the outer reviewed plan before it starts resources. */
export async function prepareMachineRunEnvironment(input: MachineRunEnvironmentInput,
  authority: MachineRunPreparationAuthority): Promise<PreparedMachineRunReference> {
  return prepareWithInspection(input, authority);
}
async function prepareWithInspection(input: MachineRunEnvironmentInput, authority: MachineRunPreparationAuthority,
  inspection?: CompatibleInspection): Promise<PreparedMachineRunReference> {
  try {
    const normalized = normalizeInput(input), issuer = normalizeAuthority(authority), provenance = await sources();
    await canonicalAncestors(dirname(normalized.directory));
    await absentRuntime(normalized.runtimeDirectory!);
    await mkdir(normalized.directory, { mode: 0o700 });
    await protectDirectory(normalized.directory, inspection);
    await syncDirectory(dirname(normalized.directory));
    const intent = { version: 1, kind: 'machine-run-preparation', ...issuer,
      requestSha256: digest(json(normalized)), sources: provenance };
    const intentBytes = json(intent);
    await writePrivate(normalized.directory, FILES[0], intentBytes, inspection);
    const prepared = await createMachineRunConfiguration(normalized);
    await verifyMachineRunConfiguration(normalized, prepared.environment, prepared.configuration);
    const environmentBytes = json({ version: 1, kind: 'machine-run-environment', input: normalized, environment: prepared.environment });
    await writePrivate(normalized.directory, FILES[1], environmentBytes, inspection);
    await writePrivate(normalized.directory, FILES[2], Buffer.from(prepared.configuration), inspection);
    const receipt = { version: 1, kind: 'machine-run-prepared', status: 'prepared', ...issuer,
      directory: normalized.directory, intentSha256: digest(intentBytes), environmentSha256: digest(environmentBytes),
      configurationSha256: digest(Buffer.from(prepared.configuration)), sources: provenance };
    const receiptBytes = json(receipt);
    await writePrivate(normalized.directory, FILES[3], receiptBytes, inspection);
    await syncDirectory(normalized.directory);
    const reference = { ...issuer, directory: normalized.directory, receiptSha256: digest(receiptBytes) };
    await loadWithInspection(reference, inspection);
    return Object.freeze(reference);
  } catch { unavailable(); }
}

/** Read-only cold load: never generates values, applies process.env, starts resources or repairs partials. */
export async function loadPreparedMachineRunEnvironment(expected: PreparedMachineRunReference): Promise<LoadedMachineRunConfiguration> {
  return loadWithInspection(expected);
}
async function loadWithInspection(expected: PreparedMachineRunReference, inspection?: CompatibleInspection): Promise<LoadedMachineRunConfiguration> {
  try {
    const reference = normalizeReference(expected);
    await privateDirectory(reference.directory, inspection);
    if (JSON.stringify((await readdir(reference.directory)).sort((left, right) => Number(left > right) - Number(left < right))) !== JSON.stringify([...FILES].sort((left, right) => Number(left > right) - Number(left < right)))) unavailable();
    const receiptBytes = await readPrivate(reference.directory, FILES[3], inspection);
    if (digest(receiptBytes) !== reference.receiptSha256) unavailable();
    const receipt = record(receiptBytes, ['version', 'kind', 'status', 'operationId', 'sourceRevision', 'directory',
      'intentSha256', 'environmentSha256', 'configurationSha256', 'sources']);
    validateReceipt(receipt, reference, await sources());
    const intentBytes = await readPrivate(reference.directory, FILES[0], inspection);
    const environmentBytes = await readPrivate(reference.directory, FILES[1], inspection);
    const configurationBytes = await readPrivate(reference.directory, FILES[2], inspection);
    assertPreparedFileDigests(receipt, intentBytes, environmentBytes, configurationBytes);
    const saved = record(environmentBytes, ['version', 'kind', 'input', 'environment']);
    if (saved.version !== 1 || saved.kind !== 'machine-run-environment') unavailable();
    const input = normalizeInput(saved.input), environment = stringMap(saved.environment);
    if (!json(input).equals(json(saved.input))) unavailable();
    if (input.directory !== reference.directory) unavailable();
    validateIntent(record(intentBytes, ['version', 'kind', 'operationId', 'sourceRevision', 'requestSha256', 'sources']),
      reference, input, receipt.sources);
    const configuration = configurationBytes.toString('utf8');
    await verifyMachineRunConfiguration(input, environment, configuration);
    await privateDirectory(reference.directory, inspection);
    if (!(await readPrivate(reference.directory, FILES[3], inspection)).equals(receiptBytes)) unavailable();
    return { environment, configuration, reference: Object.freeze(reference) };
  } catch { unavailable(); }
}

export interface CompatibleReaderAclChildObservation {
  executable: string; arguments: readonly string[]; environment: Readonly<Record<string, string>>;
  pid: number | undefined; exitCode: number | null; signalCode: NodeJS.Signals | null;
  stdoutBytes: number; stderrBytes: number;
}
/** Observe-only, synchronous metadata hook. The actual child is always executed by this owner. */
export type CompatibleReaderAclObserver = (event: Readonly<CompatibleReaderAclChildObservation>) => undefined;

/** Explicit historical-producer compatibility, authorized by independently pinned trusted outer inputs.
 * No producer/receipt/config/TLS mutation. The strict v1 default is not a compatibility fallback. */
export async function loadCompatiblePreparedMachineRunEnvironment(expected: PreparedMachineRunReference,
  rootAuthority: RootPreparedReaderAuthority, observer?: CompatibleReaderAclObserver): Promise<LoadedMachineRunConfiguration> {
  try {
    if (process.platform !== 'win32') unavailable();
    const reference = normalizeReference(expected);
    const execution = preparedReaderExecution(fileURLToPath(import.meta.url), await machineRunEnvironmentSources());
    const context = await readRootPreparedReaderAuthority(reference, rootAuthority, execution);
    // Resolve every inspection directory before starting any ACL child, then apply the unchanged private ACL policy.
    for (const row of context.inspection.directories) await windowsPrivate(row.path, false, context.inspection, observer);
    const loaded = await readCompatiblePreparedFiles(reference, context, observer);
    const again = await readRootPreparedReaderAuthority(reference, rootAuthority,
      preparedReaderExecution(fileURLToPath(import.meta.url), await machineRunEnvironmentSources()));
    if (JSON.stringify(again) !== JSON.stringify(context)) unavailable();
    return loaded;
  } catch { unavailable(); }
}

async function readCompatiblePreparedFiles(reference: PreparedMachineRunReference,
  context: PreparedReaderContext, observer?: CompatibleReaderAclObserver): Promise<LoadedMachineRunConfiguration> {
  await privateDirectory(reference.directory, context.inspection, observer);
  if (JSON.stringify((await readdir(reference.directory)).sort((left, right) => Number(left > right) - Number(left < right))) !== JSON.stringify([...FILES].sort((left, right) => Number(left > right) - Number(left < right)))) unavailable();
  const receiptBytes = await readPrivate(reference.directory, FILES[3], context.inspection, observer);
  if (digest(receiptBytes) !== reference.receiptSha256) unavailable();
  const receipt = record(receiptBytes, ['version', 'kind', 'status', 'operationId', 'sourceRevision', 'directory',
    'intentSha256', 'environmentSha256', 'configurationSha256', 'sources']);
  validateReceipt(receipt, reference, context.historicalSources);
  const intentBytes = await readPrivate(reference.directory, FILES[0], context.inspection, observer);
  const environmentBytes = await readPrivate(reference.directory, FILES[1], context.inspection, observer);
  const configurationBytes = await readPrivate(reference.directory, FILES[2], context.inspection, observer);
  assertPreparedFileDigests(receipt, intentBytes, environmentBytes, configurationBytes);
  const saved = record(environmentBytes, ['version', 'kind', 'input', 'environment']);
  if (saved.version !== 1 || saved.kind !== 'machine-run-environment') unavailable();
  const input = normalizeInput(saved.input), environment = stringMap(saved.environment);
  if (!json(input).equals(json(saved.input)) || input.directory !== reference.directory) unavailable();
  validateIntent(record(intentBytes, ['version', 'kind', 'operationId', 'sourceRevision', 'requestSha256', 'sources']),
    reference, input, receipt.sources);
  const configuration = configurationBytes.toString('utf8');
  await verifyMachineRunConfiguration(input, environment, configuration);
  await privateDirectory(reference.directory, context.inspection, observer);
  if (!(await readPrivate(reference.directory, FILES[3], context.inspection, observer)).equals(receiptBytes)) unavailable();
  return { environment, configuration, reference: Object.freeze(reference) };
}

/** Explicit Windows-only tooling context. Legacy exports retain their existing minimal child environment.
 * No inherited environment, caller-provided profile, private-body observer or ACL bypass is accepted. */
export async function prepareMachineRunEnvironmentWithWindowsInspection(input: MachineRunEnvironmentInput,
  authority: MachineRunPreparationAuthority, tools: PreparedWindowsInspectionInput): Promise<PreparedMachineRunReference> {
  try {
    const normalized = normalizeInput(input);
    const inspection = await controlledInspection(normalized.directory, tools);
    return await prepareWithInspection(normalized, authority, inspection);
  } catch { unavailable(); }
}
export async function loadPreparedMachineRunEnvironmentWithWindowsInspection(expected: PreparedMachineRunReference,
  tools: PreparedWindowsInspectionInput): Promise<LoadedMachineRunConfiguration> {
  try {
    const reference = normalizeReference(expected);
    const inspection = await controlledInspection(reference.directory, tools);
    return await loadWithInspection(reference, inspection);
  } catch { unavailable(); }
}
async function controlledInspection(directory: string, tools: PreparedWindowsInspectionInput): Promise<CompatibleInspection> {
  if (process.platform !== 'win32') unavailable();
  const inspection = preparedWindowsInspection(directory, tools);
  await verifyCompatibleInspection(inspection);
  for (const row of inspection.directories) await windowsPrivate(row.path, false, inspection);
  return inspection;
}

function assertPreparedFileDigests(receipt: JsonObject, intentBytes: Buffer,
  environmentBytes: Buffer, configurationBytes: Buffer): void {
  if (digest(intentBytes) !== receipt.intentSha256 || digest(environmentBytes) !== receipt.environmentSha256
    || digest(configurationBytes) !== receipt.configurationSha256) unavailable();
}

async function sources() {
  const original = await machineRunEnvironmentSources();
  const file = await open(fileURLToPath(import.meta.url), 'r');
  try { return { ...original, preparation: digest(await file.readFile()) }; } finally { await file.close(); }
}
function validateReceipt(receipt: JsonObject, reference: PreparedMachineRunReference, provenance: Sources): void {
  if (receipt.version !== 1 || receipt.kind !== 'machine-run-prepared' || receipt.status !== 'prepared') unavailable();
  if (receipt.operationId !== reference.operationId || receipt.sourceRevision !== reference.sourceRevision
    || receipt.directory !== reference.directory) unavailable();
  if (['intentSha256', 'environmentSha256', 'configurationSha256'].some(name => !shaValue(receipt[name]))) unavailable();
  validateSources(receipt.sources, provenance);
}
function validateIntent(intent: JsonObject, reference: PreparedMachineRunReference,
  input: MachineRunEnvironmentInput, provenance: unknown): void {
  if (intent.version !== 1 || intent.kind !== 'machine-run-preparation') unavailable();
  if (intent.operationId !== reference.operationId || intent.sourceRevision !== reference.sourceRevision
    || intent.requestSha256 !== digest(json(input))) unavailable();
  if (JSON.stringify(intent.sources) !== JSON.stringify(provenance)) unavailable();
}
function validateSources(value: unknown, expected: Sources): void {
  const actual = object(value, ['template', 'builder', 'authFactory', 'preparation']);
  if (Object.keys(expected).some(name => actual[name] !== expected[name as keyof Sources])) unavailable();
}
function normalizeAuthority(value: unknown): MachineRunPreparationAuthority {
  const item = object(value, ['operationId', 'sourceRevision']);
  if (typeof item.operationId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(item.operationId)) unavailable();
  if (typeof item.sourceRevision !== 'string' || !/^[a-f0-9]{40}$/.test(item.sourceRevision)) unavailable();
  return { operationId: item.operationId, sourceRevision: item.sourceRevision };
}
function normalizeReference(value: unknown): PreparedMachineRunReference {
  const item = object(value, ['operationId', 'sourceRevision', 'directory', 'receiptSha256']);
  const authority = normalizeAuthority({ operationId: item.operationId, sourceRevision: item.sourceRevision });
  if (!shaValue(item.receiptSha256)) unavailable();
  return { ...authority, directory: absoluteDirectory(item.directory), receiptSha256: item.receiptSha256 };
}
function normalizeInput(value: unknown): MachineRunEnvironmentInput {
  const item = object(value, ['directory', 'apiPort', 'authority', 'certificate', 'image', 'infrastructure'], ['faults', 'runtimeDirectory', 'nativeMachineImage']);
  const directory = absoluteDirectory(item.directory), apiPort = numericPort(item.apiPort);
  const runtimeDirectory = runtimeDirectoryFor(directory, item.runtimeDirectory);
  const authority = authorityEndpoint(item.authority);
  if (typeof item.certificate !== 'string' || item.certificate.length === 0 || Buffer.byteLength(item.certificate) > 65_536) unavailable();
  if (typeof item.image !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(item.image)) unavailable();
  assertOptionalNativeMachineImage(item);
  if (item.faults !== undefined && typeof item.faults !== 'boolean') unavailable();
  return { directory, apiPort, authority, certificate: item.certificate, image: item.image,
    infrastructure: infrastructure(item.infrastructure), faults: item.faults === true, runtimeDirectory,
    ...(item.nativeMachineImage !== undefined ? { nativeMachineImage: item.nativeMachineImage } : {}) };
}
function assertOptionalNativeMachineImage(item: JsonObject): asserts item is JsonObject & { nativeMachineImage?: string } {
  if (item.nativeMachineImage !== undefined
    && (typeof item.nativeMachineImage !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(item.nativeMachineImage))) unavailable();
}
function runtimeDirectoryFor(directory: string, supplied: unknown): string {
  const runtime = join(dirname(directory), 'machine-run-runtime');
  if (runtime === directory || (supplied !== undefined && supplied !== runtime)) unavailable();
  return runtime;
}
async function absentRuntime(directory: string): Promise<void> {
  try { await lstat(directory); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  unavailable();
}
function absoluteDirectory(value: unknown): string {
  if (typeof value !== 'string' || !isAbsolute(value) || value !== resolve(value) || parse(value).root === value) unavailable();
  return value;
}
function numericPort(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 65535) unavailable();
  return value;
}
function authorityEndpoint(value: unknown): string {
  if (typeof value !== 'string') unavailable();
  const url = new URL('https://' + value);
  if (url.host !== value || url.pathname !== '/' || !url.port || !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(url.hostname)) unavailable();
  if ([url.username, url.password, url.search, url.hash].some(Boolean)) unavailable();
  return value;
}
function infrastructure(value: unknown): Record<string, string> {
  const data = stringMap(value);
  object(data, INFRA_NAMES);
  if (Object.entries(INFRASTRUCTURE).some(([name, expected]) => data[name] !== expected)) unavailable();
  validatePostgres(data);
  validateRedis(data.REDIS_URL);
  return Object.fromEntries(Object.keys(data).sort((left, right) => Number(left > right) - Number(left < right)).map(name => [name, data[name]]));
}
function validatePostgres(value: Record<string, string>): void {
  if (!/^[1-9]\d{0,4}$/.test(value.POSTGRES_PORT)) unavailable();
  numericPort(Number(value.POSTGRES_PORT));
  if (!/^[a-f0-9]{64}$/.test(value.POSTGRES_PASSWORD) || !/^gaia_fresh_[a-f0-9]{32}$/.test(value.POSTGRES_DATABASE_NAME)) unavailable();
  if (!['auto', 'validate'].includes(value.DATABASE_MIGRATIONS_MODE)) unavailable();
}
function validateRedis(value: string): void {
  const url = new URL(value);
  if (url.protocol !== 'redis:' || url.hostname !== '127.0.0.1' || !url.port) unavailable();
  numericPort(Number(url.port));
  if ([url.username, url.password, url.search, url.hash].some(Boolean)) unavailable();
  if (url.pathname !== '') unavailable();
}
function stringMap(value: unknown): Record<string, string> {
  const item = object(value);
  if (Object.values(item).some(entry => typeof entry !== 'string')) unavailable();
  return item as Record<string, string>;
}
function record(bytes: Buffer, names: string[]): JsonObject {
  const item = object(JSON.parse(bytes.toString('utf8')), names);
  if (!json(item).equals(bytes)) unavailable();
  return item;
}
function object(value: unknown, names?: readonly string[], optional: readonly string[] = []): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) unavailable();
  const item = value as JsonObject;
  if (!names) return item;
  if (names.some(name => !Object.hasOwn(item, name))) unavailable();
  if (Object.keys(item).some(name => !names.includes(name) && !optional.includes(name))) unavailable();
  return item;
}
function shaValue(value: unknown): value is string { return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value); }
function json(value: unknown): Buffer { return Buffer.from(JSON.stringify(value) + '\n'); }
function digest(bytes: Buffer): string { return createHash('sha256').update(bytes).digest('hex'); }
function unavailable(): never { throw new Error('Prepared machine run environment is unavailable'); }

async function protectDirectory(directory: string, inspection?: CompatibleInspection): Promise<void> {
  if (process.platform === 'win32') await windowsPrivate(directory, true, inspection);
  else await chmod(directory, 0o700);
  await privateDirectory(directory, inspection);
}
async function privateDirectory(directory: string, inspection?: CompatibleInspection, observer?: CompatibleReaderAclObserver): Promise<void> {
  await canonicalAncestors(directory);
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) unavailable();
  if (process.platform === 'win32') await windowsPrivate(directory, false, inspection, observer);
  else if ((stat.mode & 0o777) !== 0o700 || stat.uid !== process.getuid!()) unavailable();
}
async function canonicalAncestors(directory: string): Promise<void> {
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) unavailable();
  if (!samePath(await realpath(directory), resolve(directory))) unavailable();
  const parent = dirname(directory);
  if (parent !== directory) await canonicalAncestors(parent);
}
function samePath(left: string, right: string): boolean {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}
async function writePrivate(directory: string, name: string, bytes: Buffer, inspection?: CompatibleInspection): Promise<void> {
  if (bytes.length > MAX_BYTES) unavailable();
  const handle = await open(join(directory, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally { await handle.close(); }
  await readPrivate(directory, name, inspection);
  await syncDirectory(directory);
}
async function readPrivate(directory: string, name: string, inspection?: CompatibleInspection, observer?: CompatibleReaderAclObserver): Promise<Buffer> {
  const path = join(directory, name), before = await lstat(path);
  validatePrivateFile(before);
  if (process.platform === 'win32') await windowsPrivate(path, false, inspection, observer);
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await file.stat();
    if (!sameFile(before, opened)) unavailable();
    const bytes = await readBounded(file), after = await file.stat();
    validatePrivateFile(after);
    if (bytes.length !== before.size || !sameFile(opened, after) || !sameFile(after, await lstat(path))) unavailable();
    return bytes;
  } finally { await file.close(); }
}
function validatePrivateFile(stat: Stats): void {
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > MAX_BYTES) unavailable();
  if (process.platform !== 'win32' && ((stat.mode & 0o777) !== 0o600 || stat.uid !== process.getuid!())) unavailable();
}
async function readBounded(file: FileHandle): Promise<Buffer> {
  const buffer = Buffer.alloc(MAX_BYTES + 1);
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
    if (bytesRead === 0) return buffer.subarray(0, offset);
    offset += bytesRead;
  }
  unavailable();
}
function sameFile(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size
    && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs;
}
async function syncDirectory(directory: string): Promise<void> {
  // Node/Win32 does not expose a supported directory FlushFileBuffers operation.
  // Every file is synced there; stronger directory/power-loss durability is not claimed.
  if (process.platform === 'win32') return;
  const handle = await open(directory, constants.O_RDONLY);
  try { await handle.sync(); } finally { await handle.close(); }
}
async function windowsPrivate(path: string, create: boolean, inspection?: CompatibleInspection, observer?: CompatibleReaderAclObserver): Promise<void> {
  if (inspection) await verifyCompatibleInspection(inspection);
  const script = [
    "$ErrorActionPreference='Stop'",
    "$ProgressPreference='SilentlyContinue'",
    '$target=$env:GAIA_MACHINE_RUN_PRIVATE_PATH',
    '$sid=[System.Security.Principal.WindowsIdentity]::GetCurrent().User',
    "$allowed=@($sid.Value,'S-1-5-18','S-1-5-32-544')",
    "if($env:GAIA_MACHINE_RUN_PRIVATE_CREATE -eq 'true'){",
    '$acl=New-Object System.Security.AccessControl.DirectorySecurity',
    '$acl.SetAccessRuleProtection($true,$false);$acl.SetOwner($sid)',
    'foreach($id in $allowed){',
    '$identity=New-Object System.Security.Principal.SecurityIdentifier($id)',
    "$rule=New-Object System.Security.AccessControl.FileSystemAccessRule($identity,'FullControl','ContainerInherit,ObjectInherit','None','Allow')",
    '$acl.AddAccessRule($rule)}',
    'Set-Acl -LiteralPath $target -AclObject $acl}',
    '$actual=Get-Acl -LiteralPath $target',
    '$owner=$actual.GetOwner([System.Security.Principal.SecurityIdentifier]).Value',
    "if($owner -notin $allowed){throw 'private owner'}",
    '$rules=@($actual.GetAccessRules($true,$true,[System.Security.Principal.SecurityIdentifier]))',
    "if($rules.Count -eq 0){throw 'private rules'}",
    'foreach($rule in $rules){',
    "if($rule.IdentityReference.Value -notin $allowed -or $rule.AccessControlType -ne 'Allow'){throw 'private rule'}}",
  ].join('\n');
  const executable = String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`;
  const args = ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];
  if (inspection) {
    await runCompatibleAclChild(executable, args, preparedReaderWindowsChildEnvironment(inspection, path, create), observer);
  } else {
    await runFile(String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`,
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
      { windowsHide: true, maxBuffer: 16_384, env: {
        SystemRoot: String.raw`C:\Windows`, WINDIR: String.raw`C:\Windows`, GAIA_MACHINE_RUN_PRIVATE_PATH: path,
        GAIA_MACHINE_RUN_PRIVATE_CREATE: String(create),
      } });
  }
  if (inspection) await verifyCompatibleInspection(inspection);
}

async function runCompatibleAclChild(executable: string, args: string[], environment: Record<string, string>,
  observer?: CompatibleReaderAclObserver): Promise<void> {
  const completion = await new Promise<{ error: Error | null; stdout: string; stderr: string;
    child: ReturnType<typeof execFile> }>(resolveCompletion => {
    const child = execFile(executable, args, { windowsHide: true, maxBuffer: 16_384, encoding: 'utf8', env: environment },
      (error, stdout, stderr) => resolveCompletion({ error, stdout, stderr, child }));
  });
  observer?.(Object.freeze({ executable, arguments: Object.freeze([...args]), environment: Object.freeze({ ...environment }),
    pid: completion.child.pid, exitCode: completion.child.exitCode, signalCode: completion.child.signalCode,
    stdoutBytes: Buffer.byteLength(completion.stdout), stderrBytes: Buffer.byteLength(completion.stderr) }));
  if (completion.error) throw completion.error;
}
