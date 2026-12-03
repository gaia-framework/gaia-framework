import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import type Docker from 'dockerode';
import { MachineAssignmentSchema } from '@gaia-framework/workspace-machine-protocol';
import { OperatorConfigurationFiles } from '../../config/OperatorConfigurationFiles.js';
import { machineStatePath, parseMachineAgentConfig } from '../../config/MachineAgentConfig.js';
import { MachineIdentity } from '../../identity/MachineIdentity.js';
import { createLocalMachineDockerClient } from '../../infrastructure/docker/createLocalMachineDockerClient.js';
import { assertNoMaintenanceWriter } from '../../maintenance/activation/MachineMaintenanceIdle.js';
import { MachineMaintenanceFiles } from '../../maintenance/activation/MachineMaintenanceFiles.js';
import { MachineMaintenanceLocks } from '../../maintenance/activation/MachineMaintenanceLocks.js';
import { MachineHostFileLock } from '../../process/MachineHostFileLock.js';
import { ExistingProtectedState } from '../../state/ExistingProtectedState.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { RetainedDataDisk } from '../../storage/RetainedDataDisk.js';
import { assertArchiveDirectory, assertArchiveFile, assertArchiveOperator, assertSameDirectory, createArchiveFile } from '../archive/MachineReleaseArchiveFiles.js';
import { MAX_RELEASE_MANIFEST_BYTES } from '../manifest/MachineAgentReleaseManifest.js';
import { authenticatePublishedRelease, assertPublisherIntent, comparePublisherVersions, PUBLISHER_DESCRIPTOR_LIMIT, publisherDigest,
  type PublisherReleaseIntent, type AuthenticatedPublishedTuple } from '../MachinePublishedDistribution.js';
import { assertCurrentPublisherPolicy, assertPublisherPolicyIndependent, MACHINE_PUBLISHER_POLICY, readCurrentPublisherPolicy, readPublisherFile } from '../publishing/MachinePublisherPolicy.js';

// Exact shipped definition, in the two line-ending encodings produced by Git checkout.
export const MACHINE_COMPOSE_DEFINITION_SHA256 = {
  lf: '34aff7bf81a0cacb2adfcf5e8a893d84a66c2a156b31a1d54e2869f3e5383366',
  crlf: '4067258c996e9c4b2880053c88fe9a072aec75063845f41e674d6e5612fd77a5',
} as const;
export const MACHINE_COMPOSE_SOURCE_LOG_LIMIT = 64 * 1024 * 1024;
const INPUT = '/etc/gaia/workspace-machine-agent';
const KIND = 'machine-compose-image-update';
const ENTRYPOINT = ['node', '/opt/gaia/apps/workspace-machine-agent/dist/index.js'];
const HASH = /^[a-f0-9]{64}$/;
const IMAGE = /^sha256:[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
type Container = Docker.ContainerInspectInfo;
interface Distribution { directory: string; intent: PublisherReleaseIntent }
export interface MachineComposeUpdateRequest {
  version: 1; operationId: string; project: string; composeFile: string;
  configurationDirectory: string; configurationSha256: string; filesystemUuid: string; machineId: string;
  daemonId: string; oldContainerId: string; oldImageId: string;
  oldStartedAt: string; oldFinishedAt: string; oldRestartCount: number;
  previous: Distribution; target: Distribution; expiresAt: string;
}
interface HostnameBinding { path: string; identity: string; bytes: string }
interface Pending {
  version: 1; kind: typeof KIND; operationId: string; requestSha256: string; expiresAt: string;
  project: string; daemonId: string; configurationSha256: string; targetId: string; targetImage: string;
  targetSha256: string; hostname: null;
}
interface StartedBinding {
  version: 1; pendingSha256: string; targetId: string; targetSha256: string;
  startedAt: string; restartCount: 0; hostname: HostnameBinding;
}
interface ComposeResult { stdout: string; code: number | null; signal: NodeJS.Signals | null }
export type ComposeCommand = (args: readonly string[], env: NodeJS.ProcessEnv, output: string) => Promise<ComposeResult>;
const stable = (value: unknown): string => JSON.stringify(sort(value)) + '\n';
function sort(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sort);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b, 'en')).map(([key, item]) => [key, sort(item)]));
  return value;
}
const hash = (value: unknown): string => publisherDigest(Buffer.from(stable(value)));
function fields(value: unknown, names: readonly string[]): Record<string, unknown> {
  assert(value && typeof value === 'object' && !Array.isArray(value));
  assert.deepEqual(Object.keys(value).sort(compareOrdinalStrings), [...names].sort(compareOrdinalStrings));
  return value as Record<string, unknown>;
}

function path(value: unknown): asserts value is string {
  assert(typeof value === 'string' && value !== '/' && resolve(value) === value && !/[\r\n\0]/.test(value));
}

export function parseMachineComposeUpdateRequest(raw: string): MachineComposeUpdateRequest {
  const r = fields(JSON.parse(raw), ['version', 'operationId', 'project', 'composeFile', 'configurationDirectory', 'configurationSha256',
    'filesystemUuid', 'machineId', 'daemonId', 'oldContainerId', 'oldImageId', 'oldStartedAt', 'oldFinishedAt', 'oldRestartCount', 'previous', 'target', 'expiresAt']);
  assert(r.version === 1 && typeof r.operationId === 'string' && UUID.test(r.operationId));
  assert(typeof r.project === 'string' && /^[a-z0-9][a-z0-9_-]{0,62}$/.test(r.project));
  path(r.composeFile);
  path(r.configurationDirectory);
  for (const name of ['configurationSha256', 'oldContainerId'] as const) assert(typeof r[name] === 'string' && HASH.test(r[name]));
  assert(typeof r.oldImageId === 'string' && IMAGE.test(r.oldImageId));
  assert(typeof r.machineId === 'string' && UUID.test(r.machineId));
  assert(typeof r.filesystemUuid === 'string' && UUID.test(r.filesystemUuid));
  assert(typeof r.daemonId === 'string' && r.daemonId.length > 0 && r.daemonId.length <= 256);
  assert(Number.isSafeInteger(r.oldRestartCount) && Number(r.oldRestartCount) >= 0);
  for (const name of ['oldStartedAt', 'oldFinishedAt', 'expiresAt'] as const) assert(typeof r[name] === 'string' && Number.isFinite(Date.parse(r[name])));
  for (const name of ['previous', 'target'] as const) {
    const d = fields(r[name], ['directory', 'intent']);
    path(d.directory);
    assertPublisherIntent(d.intent as PublisherReleaseIntent);
  }

  return structuredClone(r) as unknown as MachineComposeUpdateRequest;
}

function pending(raw: string): Pending {
  const r = fields(JSON.parse(raw), ['version', 'kind', 'operationId', 'requestSha256', 'expiresAt', 'project', 'daemonId',
    'configurationSha256', 'targetId', 'targetImage', 'targetSha256', 'hostname']);
  assert(r.version === 1 && r.kind === KIND && typeof r.operationId === 'string' && UUID.test(r.operationId));
  for (const name of ['requestSha256', 'configurationSha256', 'targetId', 'targetSha256'] as const) assert(typeof r[name] === 'string' && HASH.test(r[name]));
  assert(typeof r.targetImage === 'string' && IMAGE.test(r.targetImage));
  assert(typeof r.expiresAt === 'string' && Number.isFinite(Date.parse(r.expiresAt)));
  assert(typeof r.project === 'string' && /^[a-z0-9][a-z0-9_-]{0,62}$/.test(r.project));
  assert(typeof r.daemonId === 'string' && r.daemonId.length > 0 && r.daemonId.length <= 256);
  assert(r.hostname === null, 'Created target has no prospective hostname inode');
  assert(raw === stable(r));
  return r as unknown as Pending;
}

function startedBinding(raw: string, permit: Pending): StartedBinding {
  const r = fields(JSON.parse(raw), ['version', 'pendingSha256', 'targetId', 'targetSha256', 'startedAt', 'restartCount', 'hostname']);
  assert(r.version === 1 && r.pendingSha256 === hash(permit) && r.targetId === permit.targetId
    && typeof r.targetSha256 === 'string' && HASH.test(r.targetSha256) && r.restartCount === 0
    && typeof r.startedAt === 'string' && Date.parse(r.startedAt) > 0);
  const h = fields(r.hostname, ['path', 'identity', 'bytes']);
  path(h.path);
  assert(h.path.endsWith('/' + permit.targetId + '/hostname') && typeof h.identity === 'string' && h.identity.length <= 1024
    && h.bytes === permit.targetId.slice(0, 12) + '\n');
  assert(raw === stable(r));
  return r as unknown as StartedBinding;
}

async function optional(file: string): Promise<string | undefined> {
  try { return (await readPublisherFile(file, 16_384)).raw.toString('utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
    return undefined;
  }
  throw error;
  }
}

async function sync(directory: string): Promise<void> {
  const f = await open(directory, 'r');
  try { await f.sync(); } finally { await f.close(); }
}

async function write(file: string, value: unknown): Promise<void> {
  const bytes = Buffer.from(stable(value));
  assert(bytes.length <= 16_384);
  const parent = await assertArchiveDirectory(dirname(file), true);
  const f = await createArchiveFile(file);
  try {
    await f.writeFile(bytes);
    await f.sync();
    assert((await assertArchiveFile(f, file, 16_384)).size === BigInt(bytes.length));
  }
  finally { await f.close(); }
  assertSameDirectory(parent, await assertArchiveDirectory(dirname(file), true));
  await sync(dirname(file));
  assert(await optional(file) === bytes.toString('utf8'));
}

async function record(directory: string, name: string, value: unknown): Promise<void> { await write(join(directory, name + '.json'), value); }

async function hostname(file: string): Promise<HostnameBinding> {
  const observed = await readPublisherFile(file, 256, false);
  return { path: file, identity: observed.identity, bytes: observed.raw.toString('utf8') };
}

/** Public deployment bindings only; never serialize Docker Env, secrets, logs or arbitrary response bodies. */
export function composeContainerBinding(c: Container, includeHostnamePath = true): unknown {
  return { id: c.Id, image: c.Image, name: c.Name, created: c.Created, hostnamePath: includeHostnamePath ? c.HostnamePath : undefined,
    hostname: c.Config.Hostname, entrypoint: c.Config.Entrypoint, command: c.Config.Cmd, user: c.Config.User,
    workingDirectory: c.Config.WorkingDir, labels: c.Config.Labels,
    mounts: mounts(c),
    policy: { readonly: c.HostConfig.ReadonlyRootfs, privileged: c.HostConfig.Privileged, pidMode: c.HostConfig.PidMode,
      network: c.HostConfig.NetworkMode, init: c.HostConfig.Init, restart: c.HostConfig.RestartPolicy,
      capAdd: c.HostConfig.CapAdd, capDrop: c.HostConfig.CapDrop, security: c.HostConfig.SecurityOpt,
      pids: c.HostConfig.PidsLimit, memory: c.HostConfig.Memory, nanoCpus: c.HostConfig.NanoCpus, tmpfs: c.HostConfig.Tmpfs } };
}

function assertAgent(c: Container, project: string, image: string, created = false): void {
  assert(HASH.test(c.Id) && c.Image === image && c.Config.Labels?.['com.docker.compose.project'] === project
    && c.Config.Labels?.['com.docker.compose.service'] === 'agent' && c.Config.Labels?.['com.docker.compose.oneoff'] === 'False');
  assert.deepEqual(c.Config.Entrypoint, ENTRYPOINT);
  assert(!c.Config.Cmd?.length);
  assert(c.Config.Hostname === c.Id.slice(0, 12)
    && (created && c.HostnamePath === '' || c.HostnamePath.endsWith('/' + c.Id + '/hostname')));
  const restart = c.HostConfig.RestartPolicy;
  assert(c.HostConfig.ReadonlyRootfs && !c.HostConfig.Privileged && c.HostConfig.PidMode !== 'host'
    && restart?.Name === 'no' && restart.MaximumRetryCount === 0);
  assert(c.Config.User === '0:0' && c.Config.WorkingDir === '/opt/gaia' && c.HostConfig.Init === true && c.HostConfig.PidsLimit === 128
    && c.HostConfig.Memory === 256 * 1024 * 1024 && c.HostConfig.NanoCpus === 500_000_000
    && c.HostConfig.NetworkMode === project + '_default' && !Object.keys(c.HostConfig.PortBindings ?? {}).length);
  assert.deepEqual(c.HostConfig.CapDrop ?? [], ['ALL']);
  assert.deepEqual((c.HostConfig.CapAdd ?? []).map((name: unknown) => {
    assert(typeof name === 'string');
    return name.startsWith('CAP_') ? name.slice(4) : name;
  }).sort(compareOrdinalStrings), ['CHOWN', 'DAC_OVERRIDE', 'FOWNER']);
  assert.deepEqual(c.HostConfig.SecurityOpt, ['no-new-privileges:true']);
}

function assertStopped(c: Container, old: boolean): void {
  assert(!c.State.Running && !c.State.Restarting && !c.State.Paused && c.State.Pid === 0 && !c.State.OOMKilled
    && c.State.ExitCode === 0 && !c.State.Error && c.RestartCount === 0
    && (old ? c.State.Status === 'exited' : c.State.Status === 'created'));
}

function mounts(c: Container): unknown {
  const destinations = new Set<string>();
  const rows = c.Mounts.map(m => {
    assert(typeof m.Type === 'string' && typeof m.Source === 'string' && typeof m.Destination === 'string'
      && typeof m.RW === 'boolean' && typeof m.Propagation === 'string');
    assert(!destinations.has(m.Destination), 'Duplicate Compose mount destination');
    destinations.add(m.Destination);
    return { type: m.Type, source: m.Source, destination: m.Destination, rw: m.RW, propagation: m.Propagation };
  });
  return rows.sort((a, b) => compareOrdinalStrings(a.destination, b.destination));
}

async function signed(d: Distribution, policy: Awaited<ReturnType<typeof readCurrentPublisherPolicy>>): Promise<AuthenticatedPublishedTuple> {
  await assertArchiveDirectory(d.directory, true);
  const descriptor = await readPublisherFile(join(d.directory, 'release-distribution.json'), PUBLISHER_DESCRIPTOR_LIMIT);
  const signature = await readPublisherFile(join(d.directory, 'release-distribution.sig'), 64);
  const manifest = await readPublisherFile(join(d.directory, 'release-manifest.json'), MAX_RELEASE_MANIFEST_BYTES);
  return authenticatePublishedRelease(descriptor.raw, signature.raw, manifest.raw, policy, d.intent);
}

async function onlyAgent(docker: Docker, project: string): Promise<Container> {
  const rows = await docker.listContainers({ all: true, filters: { label: [`com.docker.compose.project=${project}`, 'com.docker.compose.service=agent', 'com.docker.compose.oneoff=False'] } });
  assert(rows.length === 1);
  return docker.getContainer(rows[0].Id).inspect();
}

async function retainStoppedLogs(docker: Docker, id: string, destination: string): Promise<{ bytes: number; sha256: string }> {
  // A positively stopped source has a finite follow stream. Drain to EOF even after sink/size refusal.
  const file = await createArchiveFile(destination);
  let bytes = 0, failure: unknown;
  const digest = createHash('sha256');
  try {
    const source = await docker.getContainer(id).logs({ stdout: true, stderr: true, timestamps: true, follow: true });
    assert(Buffer.isBuffer(source) || source instanceof Readable);
    const stream = Buffer.isBuffer(source) ? Readable.from([source]) : source;
    for await (const chunk of stream) {
      assert(Buffer.isBuffer(chunk));
      bytes += chunk.length;
      if (bytes <= MACHINE_COMPOSE_SOURCE_LOG_LIMIT && failure === undefined) {
        try {
          await file.writeFile(chunk);
          digest.update(chunk);
        } catch (error) { failure = error; }
      }
    }
    try { await file.sync(); } catch (error) { failure ??= error; }
    if (failure !== undefined) throw failure;
    assert(bytes <= MACHINE_COMPOSE_SOURCE_LOG_LIMIT, 'Source logs exceed retained bound; original drained without selection');
    return { bytes, sha256: digest.digest('hex') };
  } finally {
    await file.close();
    await sync(dirname(destination));
  }
}
/** One ordinary Docker child, drained to natural close/EOF. No timeout signal, retry, rollback or shell. */
export const executeCompose: ComposeCommand = async (args, env, output) => {
  await assertArchiveDirectory(dirname(output), true);
  const stdout = await createArchiveFile(output + '.stdout');
  let stderr: typeof stdout | undefined;
  const failures: unknown[] = [];
  let outcome: ComposeResult | undefined;
  let originalExit: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  try {
    const errorFile = await createArchiveFile(output + '.stderr');
    stderr = errorFile;
    const child = spawn('/usr/bin/docker', [...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => {
        originalExit = { code, signal };
        resolveExit(originalExit);
      });
    });
    const drain = async (stream: AsyncIterable<Buffer>, file: typeof stdout) => {
      let bytes = 0, failure: unknown;
      const retained: Buffer[] = [];
      for await (const chunk of stream) {
        bytes += chunk.length;
        if (bytes <= 2_097_152 && failure === undefined) {
          try {
            await file.writeFile(chunk);
            retained.push(chunk);
          } catch (error) { failure = error; }
        }
      }
      try { await file.sync(); } catch (error) { failure ??= error; }
      if (failure !== undefined) throw failure;
      assert(bytes <= 2_097_152, 'Compose output overflow; original drained');
      return Buffer.concat(retained).toString('utf8');
    };
    const results = await Promise.allSettled([exit, drain(child.stdout!, stdout), drain(child.stderr!, errorFile)]);
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (rejected.length) throw new AggregateError(rejected.map(result => result.reason), 'Compose original/stream failure; all originals settled');
    const closed = results[0];
    const text = results[1];
    assert(closed.status === 'fulfilled' && text.status === 'fulfilled');
    outcome = { ...closed.value, stdout: text.value };
  } catch (error) { failures.push(error); }
  // Cleanup never replaces a primary failure or erases an observed original exit.
  const closed = await Promise.allSettled([stdout.close(), stderr?.close()]);
  for (const result of closed) if (result.status === 'rejected') failures.push(result.reason);
  try { await sync(dirname(output)); } catch (error) { failures.push(error); }
  if (failures.length) {
    if (originalExit) failures.unshift(new Error('Compose original child exit retained', { cause: originalExit }));
    throw new AggregateError(failures, 'Compose original/cleanup outcome uncertain; retained outputs');
  }
  assert(outcome);
  return outcome;
};

/** Explicit stopped ordinary-Compose update. No enrollment, drain, signals, pulls, builds or native authority. */
export async function updateMachineComposeImage(request: MachineComposeUpdateRequest, command: ComposeCommand = executeCompose) {
  assertArchiveOperator();
  request = parseMachineComposeUpdateRequest(stable(request));
  const remaining = Date.parse(request.expiresAt) - Date.now();
  assert(remaining > 0 && remaining <= 120_000);
  const end = performance.now() + remaining;
  const live = () => { assert(Date.now() < Date.parse(request.expiresAt) && performance.now() < end, 'Original Compose update expired'); };
  const docker = createLocalMachineDockerClient(), locks = new MachineMaintenanceLocks();
  const coordinator = await locks.acquireCoordinator();
  let operations: Awaited<ReturnType<typeof locks.closeAdmission>> | undefined;
  let release: MachineHostFileLock | undefined, agent: MachineHostFileLock | undefined;
  const input = request.configurationDirectory, history = join(input, 'release-history'), operation = request.operationId;
  try {
    await assertArchiveDirectory(input, true);
    await new MachineMaintenanceFiles(input).assertAbsent();
    operations = await locks.closeAdmission();
    const runtime = new ProtectedStateDirectory('/run/gaia-workspace-machine-agent');
    release = await MachineHostFileLock.acquire(runtime, 'release.lock', 'exclusive');
    agent = await MachineHostFileLock.acquire(runtime, 'agent.lock', 'exclusive');
    const configuration = new OperatorConfigurationFiles(input), raw = await configuration.configuration(), config = parseMachineAgentConfig(raw);
    assert(!('nativeCapacityPolicySha256' in config), 'Native capacity policy requires the native installer');
    assert(publisherDigest(Buffer.from(raw)) === request.configurationSha256
      && config.disk.filesystemUuid === request.filesystemUuid && await configuration.enrollmentToken() === undefined);
    const disk = new RetainedDataDisk(config.disk);
    await disk.verify();
    const state = new ProtectedStateDirectory(machineStatePath(config)), identity = await MachineIdentity.loadExisting(state);
    assert(identity.machineId === request.machineId && !await identity.pendingRotation());
    const originalState = new ExistingProtectedState(state.root), assignmentRaw = await originalState.read('identity', 'assignment.json');
    const assignment = MachineAssignmentSchema.parse(JSON.parse(assignmentRaw));
    assert(assignment.machineId === request.machineId);
    const definition = await readPublisherFile(request.composeFile, 65_536, false);
    assert(definition.sha256 === MACHINE_COMPOSE_DEFINITION_SHA256.lf || definition.sha256 === MACHINE_COMPOSE_DEFINITION_SHA256.crlf,
      'Compose definition differs from the shipped file');
    const configFile = await readPublisherFile(join(input, 'config.json'), 16_384);
    for (const distribution of [request.previous, request.target]) assertPublisherPolicyIndependent(MACHINE_PUBLISHER_POLICY, distribution.directory, input);
    const policy = await readCurrentPublisherPolicy(MACHINE_PUBLISHER_POLICY), previous = await signed(request.previous, policy), target = await signed(request.target, policy);
    assert(previous.descriptor.imageId === request.oldImageId && target.descriptor.imageId !== request.oldImageId
      && comparePublisherVersions(target.descriptor.version, previous.descriptor.version) > 0);
    const engine = await docker.info(), version = await docker.version();
    const securityOptions: unknown = engine.SecurityOptions;
    assert(Array.isArray(securityOptions) && securityOptions.every((value: unknown) => typeof value === 'string' && !value.includes('rootless')));
    assert(engine.ID === request.daemonId && engine.OSType === 'linux'
      && /^1\.(\d+)$/.test(version.ApiVersion) && Number(version.ApiVersion.split('.')[1]) >= 45);
    let architecture = engine.Architecture;
    if (architecture === 'x86_64') architecture = 'amd64';
    else if (architecture === 'aarch64') architecture = 'arm64';
    assert(target.descriptor.architecture === 'linux/' + architecture && previous.descriptor.architecture === target.descriptor.architecture
      && config.images.architecture === target.descriptor.architecture);
    const image = await docker.getImage(target.descriptor.imageId).inspect();
    assert(image.Id === target.descriptor.imageId && image.Os === 'linux'
      && target.descriptor.architecture === 'linux/' + (image.Architecture === 'x86_64' ? 'amd64' : image.Architecture));
    const old = await onlyAgent(docker, request.project);
    assertAgent(old, request.project, request.oldImageId);
    assertStopped(old, true);
    assert(old.Id === request.oldContainerId && old.State.StartedAt === request.oldStartedAt && old.State.FinishedAt === request.oldFinishedAt
      && old.RestartCount === request.oldRestartCount);
    const expectedMounts = [
      ['/var/run/docker.sock', '/var/run/docker.sock', true], [config.disk.mountpoint, config.disk.mountpoint, true],
      [input, INPUT, true], ['/run/gaia-workspace-machine-agent', '/run/gaia-workspace-machine-agent', true],
      ['/var/lib/gaia-machine-installations', '/var/lib/gaia-machine-installations', false], ['/run/udev/data', '/run/udev/data', false],
    ].map(([source, destination, rw]) => ({ source, destination, rw })).sort((a, b) => compareOrdinalStrings(String(a.destination), String(b.destination)));
    assert.deepEqual(old.Mounts.map(m => ({ source: m.Source, destination: m.Destination, rw: m.RW })).sort((a, b) => compareOrdinalStrings(a.destination, b.destination)), expectedMounts);
    for (const row of await docker.listContainers({ all: true })) if (row.Id !== old.Id) await assertNoMaintenanceWriter(await docker.getContainer(row.Id).inspect(), identity.machineId,
      [state.root, join(config.disk.mountpoint, 'managed-workspaces')], (await lstat(config.disk.mountpoint)).dev);
    await mkdir(history, { mode: 0o700 }).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; });
    await assertArchiveDirectory(history, true);
    await sync(input);
    const directory = join(history, operation + '.compose');
    await mkdir(directory, { mode: 0o700 });
    await sync(history);
    // Preserve source inspect/log facts before ordinary Compose recreation may remove its old container.
    const logs = await retainStoppedLogs(docker, old.Id, join(directory, 'old-container.logs'));
    await record(directory, 'old-container', { binding: composeContainerBinding(old), state: old.State,
      logsSha256: logs.sha256, logsBytes: logs.bytes });
    const dockerConfig = join(directory, 'docker-config');
    await mkdir(dockerConfig, { mode: 0o700 });
    await sync(directory);
    const baseArgs = ['--host', 'unix:///var/run/docker.sock', 'compose', '--project-name', request.project, '--project-directory', dirname(request.composeFile), '--env-file', '/dev/null', '--file', request.composeFile];
    const env = { PATH: '/usr/bin:/bin', LANG: 'C', GAIA_MACHINE_AGENT_IMAGE: target.descriptor.imageId,
      GAIA_MACHINE_DATA_MOUNT: config.disk.mountpoint, GAIA_MACHINE_CONFIG_DIRECTORY: input, DOCKER_CONFIG: dockerConfig };
    const current = async () => {
      live();
      await assertCurrentPublisherPolicy(policy);
      await disk.verify();
      const definitionNow = await readPublisherFile(request.composeFile, 65_536, false), configNow = await readPublisherFile(join(input, 'config.json'), 16_384);
      assert(definitionNow.identity === definition.identity && definitionNow.sha256 === definition.sha256
        && configNow.identity === configFile.identity && configNow.sha256 === configFile.sha256
        && (await docker.info()).ID === request.daemonId);
      await assertCurrentPublisherPolicy(policy);
      live();
    };
    const run = async (phase: string, args: readonly string[], selectedImage = target.descriptor.imageId) => {
      await current();
      const result = await command([...baseArgs, ...args], { ...env, GAIA_MACHINE_AGENT_IMAGE: selectedImage }, join(directory, phase));
      await record(directory, phase + '-exit', { code: result.code, signal: result.signal });
      assert(result.code === 0 && result.signal === null, 'Compose original failed; preserve prefix');
      await current();
      return result.stdout;
    };
    const effective = JSON.parse(await run('config', ['config', '--format', 'json'])) as { services: { agent: { image: string } } };
    assert(effective.services.agent.image === target.descriptor.imageId);
    const configHash = (text: string) => {
      const match = /^agent\s+([a-f0-9]{64})\s*$/.exec(text);
      assert(match, 'Compose effective service hash unavailable');
      return match[1];
    };
    const sourceConfigHash = configHash(await run('source-config-hash', ['config', '--hash', 'agent'], request.oldImageId));
    const targetConfigHash = configHash(await run('target-config-hash', ['config', '--hash', 'agent']));
    assert(old.Config.Labels['com.docker.compose.config-hash'] === sourceConfigHash
      && old.Config.Labels['com.docker.compose.project.config_files'] === request.composeFile);
    await record(directory, 'prepared', { request, previous, target, old: composeContainerBinding(old), oldState: old.State, effectiveConfigSha256: hash(effective) });
    // Denial is durable BEFORE Compose can remove/recreate the stopped old container.
    const initial = { version: 1, kind: KIND, operationId: operation, requestSha256: hash(request), expiresAt: request.expiresAt,
      status: 'selection-pending' };
    await write(join(input, 'maintenance-pending.json'), initial);
    await assertCurrentPublisherPolicy(policy);
    await disk.verify();
    live();
    const oldAtCreate = await docker.getContainer(old.Id).inspect();
    assertStopped(oldAtCreate, true);
    assert(hash(composeContainerBinding(oldAtCreate)) === hash(composeContainerBinding(old))
      && oldAtCreate.State.StartedAt === old.State.StartedAt && oldAtCreate.State.FinishedAt === old.State.FinishedAt);
    await run('create', ['up', '--no-start', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate', 'agent']);
    const next = await onlyAgent(docker, request.project);
    assertAgent(next, request.project, target.descriptor.imageId, true);
    assertStopped(next, false);
    assert(next.Id !== old.Id && next.Config.Labels['com.docker.compose.config-hash'] === targetConfigHash);
    assert.deepEqual(mounts(next), mounts(old));
    const permit: Pending = { version: 1, kind: KIND, operationId: operation, requestSha256: hash(request), expiresAt: request.expiresAt,
      project: request.project, daemonId: request.daemonId, configurationSha256: request.configurationSha256,
      targetId: next.Id, targetImage: next.Image, targetSha256: hash(composeContainerBinding(next, false)), hostname: null };
    // Exact source -> target guard CAS, retaining original selection-pending bytes.
    const pendingPath = join(input, 'maintenance-pending.json');
    assert(await optional(pendingPath) === stable(initial));
    await record(directory, 'selection-pending', initial);
    const stagedPermit = join(input, '.compose-' + operation + '-maintenance-pending.json');
    await write(stagedPermit, permit);
    assert(await optional(pendingPath) === stable(initial));
    live();
    await rename(stagedPermit, pendingPath);
    await sync(input);
    assert(await optional(pendingPath) === stable(permit));
    await record(directory, 'created', { target: composeContainerBinding(next), pendingSha256: hash(permit) });
    // Raw ENTRYPOINT requires agent.lock only. Pending prevents all pre-agent auth/work.
    await agent.release();
    agent = undefined;
    await run('start', ['start', 'agent']);
    const started = await onlyAgent(docker, request.project);
    assertAgent(started, request.project, next.Image);
    assert(started.Id === next.Id && started.State.Running && started.State.Pid > 0 && !started.State.Restarting && started.RestartCount === 0
      && hash(composeContainerBinding(started, false)) === permit.targetSha256);
    const name = await hostname(started.HostnamePath);
    assert(name.bytes === next.Id.slice(0, 12) + '\n');
    const binding: StartedBinding = { version: 1, pendingSha256: hash(permit), targetId: next.Id,
      targetSha256: hash(composeContainerBinding(started)), startedAt: started.State.StartedAt, restartCount: 0, hostname: name };
    const bindingRaw = stable(binding), bindingPath = join(directory, 'started-binding.json');
    // Publish complete actual post-start facts atomically; never rewrite the pending target into a prospective inode.
    const stagedBinding = join(directory, '.started-binding-' + randomUUID());
    await write(stagedBinding, binding);
    assert(await optional(bindingPath) === undefined);
    await rename(stagedBinding, bindingPath);
    await sync(directory);
    const held = join(directory, 'startup-held.json');
    while (await optional(held) === undefined) {
      live();
      const waiting = await onlyAgent(docker, request.project);
      assert(waiting.Id === next.Id && waiting.State.Running && waiting.State.Pid > 0 && hash(composeContainerBinding(waiting)) === binding.targetSha256
        && waiting.State.StartedAt === binding.startedAt && waiting.RestartCount === 0);
      await delay(20);
    }
    const claim = JSON.parse((await optional(held))!);
    assert(claim.pendingSha256 === hash(permit) && claim.startedBindingSha256 === hash(binding) && claim.targetId === next.Id);
    const running = await onlyAgent(docker, request.project);
    assertAgent(running, request.project, next.Image);
    assert(running.Id === next.Id && running.State.Running && !running.State.Restarting && running.RestartCount === 0
      && hash(composeContainerBinding(running)) === binding.targetSha256 && running.State.StartedAt === binding.startedAt
      && await optional(bindingPath) === bindingRaw);
    assert(publisherDigest(Buffer.from(await configuration.configuration())) === request.configurationSha256
      && await configuration.enrollmentToken() === undefined
      && await originalState.read('identity', 'assignment.json') === assignmentRaw && !await identity.pendingRotation());
    const currentIdentity = await MachineIdentity.loadExisting(state);
    assert(currentIdentity.machineId === identity.machineId && currentIdentity.publicKey === identity.publicKey);
    await disk.verify();
    assert((await docker.info()).ID === request.daemonId);
    await assertCurrentPublisherPolicy(policy);
    live();
    await record(directory, 'selected', { version: 1, operationId: operation, pendingSha256: hash(permit), targetId: next.Id, imageId: next.Image });
    // A durable authorization fact precedes the final marker removal. It does not assert removal happened.
    await record(directory, 'clear-authorized', { pendingSha256: hash(permit), targetId: next.Id });
    assert(await optional(join(input, 'maintenance-pending.json')) === stable(permit));
    await current();
    await rename(join(input, 'maintenance-pending.json'), join(directory, 'retired-pending.json'));
    await sync(input);
    await sync(directory);
    await record(directory, 'cleared', { pendingSha256: hash(permit), targetId: next.Id });
    return { kind: 'machine-compose-image-selected', operationId: operation, previousContainerId: old.Id,
      targetContainerId: next.Id, imageId: next.Image, backendReadiness: 'NOT_OBSERVED' as const };
  } finally {
    await agent?.release();
    await release?.release();
    await operations?.release();
    await coordinator.release();
  }
}

/** Denial-only pre-agent wait: never returns while pending, never enrolls/authenticates or grants work. */
export async function waitForMachineComposeStartup(): Promise<boolean> {
  const path = join(INPUT, 'maintenance-pending.json'), raw = await optional(path);
  if (raw === undefined) return false;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return false; }
  if (!value || typeof value !== 'object' || !('kind' in value) || value.kind !== KIND) return false;
  const permit = pending(raw);
  assert(process.argv.length === 2);
  const remaining = Date.parse(permit.expiresAt) - Date.now();
  assert(remaining > 0 && remaining <= 120_000);
  const deadline = performance.now() + remaining;
  const docker = createLocalMachineDockerClient();
  const directory = join(INPUT, 'release-history', permit.operationId + '.compose'), held = join(directory, 'startup-held.json');
  const bindingPath = join(directory, 'started-binding.json');
  const bindingRaw = await waitForComposeStartedBinding(INPUT, raw, async () => {
    const current = await docker.getContainer(permit.targetId).inspect();
    assertAgent(current, permit.project, permit.targetImage, true);
    assert(current.Id === permit.targetId && current.State.Running && current.State.Pid > 0 && current.RestartCount === 0
      && hash(composeContainerBinding(current, false)) === permit.targetSha256);
  });
  const binding = startedBinding(bindingRaw, permit);
  const check = async () => {
    assert(Date.now() < Date.parse(permit.expiresAt) && performance.now() < deadline);
    assert((await docker.info()).ID === permit.daemonId && await optional(bindingPath) === bindingRaw);
    const current = await docker.getContainer(permit.targetId).inspect();
    assertAgent(current, permit.project, permit.targetImage);
    const local = await hostname('/etc/hostname');
    assertComposeStartupBinding(raw, bindingRaw, current, local, await readFile('/proc/sys/kernel/hostname', 'utf8'),
      publisherDigest(Buffer.from(await new OperatorConfigurationFiles(INPUT).configuration())));
  };
  await check();
  const stat = await readFile('/proc/self/stat', 'utf8'), birth = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  const claim = { pendingSha256: hash(permit), startedBindingSha256: hash(binding), targetId: permit.targetId, pid: process.pid, birth };
  const before = await optional(held);
  if (before === undefined) {
    // Reserve one startup before publishing its complete factual record. A crashed prefix is not adopted.
    await mkdir(join(directory, 'startup-held-owner'), { mode: 0o700 });
    await sync(directory);
    const temporary = join(directory, '.startup-held-' + randomUUID());
    await write(temporary, claim);
    assert(await optional(held) === undefined);
    await rename(temporary, held);
    await sync(directory);
  } else assert(before === stable(claim), 'Another startup already consumed this exact selection');
  await waitForComposePendingRetirement(INPUT, raw, check);

  return true;
}

/** Pure comparison only; actual startup supplies Docker/kernel/protected-file observations above. */
export function assertComposeStartupBinding(raw: string, bindingRaw: string, current: Container, local: HostnameBinding, kernelHostname: string, configurationSha256: string): void {
  const permit = pending(raw), binding = startedBinding(bindingRaw, permit);
  assertAgent(current, permit.project, permit.targetImage);
  assert(current.State.Running && current.State.Pid > 0 && current.RestartCount === 0 && current.Id === permit.targetId
    && hash(composeContainerBinding(current, false)) === permit.targetSha256 && hash(composeContainerBinding(current)) === binding.targetSha256
    && current.State.StartedAt === binding.startedAt && current.HostnamePath === binding.hostname.path);
  assert(local.identity === binding.hostname.identity && local.bytes === binding.hostname.bytes
    && kernelHostname === binding.hostname.bytes && configurationSha256 === permit.configurationSha256);
}

/** Waits for actual original post-start facts only; missing data never permits pre-agent progress. */
export async function waitForComposeStartedBinding(input: string, raw: string, observe: () => Promise<void>): Promise<string> {
  const permit = pending(raw), marker = join(input, 'maintenance-pending.json');
  const file = join(input, 'release-history', permit.operationId + '.compose', 'started-binding.json');
  const left = Date.parse(permit.expiresAt) - Date.now();
  assert(left > 0 && left <= 120_000);
  const end = performance.now() + left;
  for (;;) {
    assert(Date.now() < Date.parse(permit.expiresAt) && performance.now() < end, 'Pending Compose binding expired without admission');
    assert(await optional(marker) === raw);
    await observe();
    const binding = await optional(file);
    if (binding !== undefined) {
      startedBinding(binding, permit);
      return binding;
    }
    await delay(20);
  }
}

/** Same pending-byte state machine used by the startup owner; it confers no admission. */
export async function waitForComposePendingRetirement(input: string, raw: string, check: () => Promise<void>): Promise<void> {
  const permit = pending(raw), path = join(input, 'maintenance-pending.json');
  const directory = join(input, 'release-history', permit.operationId + '.compose');
  const left = Date.parse(permit.expiresAt) - Date.now();
  assert(left > 0 && left <= 120_000);
  const end = performance.now() + left;
  for (;;) {
    assert(Date.now() < Date.parse(permit.expiresAt) && performance.now() < end, 'Pending Compose startup expired without admission');
    const current = await optional(path);
    if (current === undefined) {
      assert(await optional(join(directory, 'retired-pending.json')) === raw);
      const cleared = await optional(join(directory, 'clear-authorized.json'));
      if (cleared !== undefined) {
        assert(cleared === stable({ pendingSha256: hash(permit), targetId: permit.targetId }));
        await check();
        return;
      }
      await check();
      await delay(20);
      continue;
    }
    assert(current === raw);
    await check();
    await delay(20);
  }
}
