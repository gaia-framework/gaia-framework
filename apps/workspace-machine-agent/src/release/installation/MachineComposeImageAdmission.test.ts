import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, mock } from 'node:test';
import { Readable } from 'node:stream';
import Docker from 'dockerode';
import { MachineIdentity } from '../../identity/MachineIdentity.js';
import { ProtectedStateDirectory } from '../../state/ProtectedStateDirectory.js';
import { RetainedDataDisk } from '../../storage/RetainedDataDisk.js';
import { MACHINE_PUBLISHER_POLICY } from '../publishing/MachinePublisherPolicy.js';
import { publisherDigest } from '../MachinePublishedDistribution.js';
import { publisherFixture, publisherNativeOptions, signFixture, writePolicy } from '../publishing/MachinePublishedReleaseImport.fixture.js';
import { assertComposeStartupBinding, composeContainerBinding, MACHINE_COMPOSE_DEFINITION_SHA256, MACHINE_COMPOSE_SOURCE_LOG_LIMIT, parseMachineComposeUpdateRequest,
  updateMachineComposeImage, waitForComposePendingRetirement, waitForComposeStartedBinding,
  type ComposeCommand, type MachineComposeUpdateRequest } from './MachineComposeImageAdmission.js';

// These owning tests use real protected files/signatures/locks but mocked Docker/disk/Compose ports.
// They do not qualify a physical disk, Docker-created HostnamePath or a live Compose deployment.
const canonical = (v: unknown): string => JSON.stringify(order(v)) + '\n';
function order(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(order);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b, 'en')).map(([k, x]) => [k, order(x)]));
  return v;
}
const digest = (v: unknown) => publisherDigest(Buffer.from(canonical(v)));
async function fixture(lineEnding?: 'lf' | 'crlf') {
  const f = await publisherFixture(), source = join(f.root, 'previous'), input = join(f.root, 'input'), disk = join(f.root, 'data');
  for (const p of [source, input, disk]) await mkdir(p, { mode: 0o700 });
  for (const name of ['release-distribution.json', 'release-distribution.sig', 'release-manifest.json']) {
    await writeFile(join(source, name), await readFile(join(f.distribution, name)), { flag: 'wx', mode: 0o600 });
  }
  const oldImage = f.descriptor.imageId, previousIntent = { ...f.intent };
  f.intent = { ...f.intent, version: '1.2.4', sourceRef: 'refs/tags/v1.2.4', sourceRevision: 'c'.repeat(40) };
  Object.assign(f.descriptor, f.intent);
  const manifest = JSON.parse(f.manifest.toString('utf8')); manifest.imageId = 'sha256:' + 'd'.repeat(64); manifest.sourceRevision = f.intent.sourceRevision;
  f.manifest = Buffer.from(JSON.stringify(manifest) + '\n');
  f.descriptor.imageId = manifest.imageId; f.descriptor.manifest = { ...f.descriptor.manifest, sha256: publisherDigest(f.manifest), bytes: f.manifest.length };
  await writeFile(join(f.distribution, 'release-manifest.json'), f.manifest, { mode: 0o600 }); await signFixture(f);
  const configuration = { version: 1, endpoint: 'wss://backend.example.test/workspace-machines/connect',
    disk: { mountpoint: disk, filesystemUuid: randomUUID(), minimumAvailableBytes: 1 },
    images: { architecture: f.intent.architecture, allowed: { supervisor: [oldImage], workload: [oldImage] } },
    capacity: { cpuMillis: 1000, memoryBytes: 1_073_741_824 } };
  const raw = JSON.stringify(configuration) + '\n'; await writeFile(join(input, 'config.json'), raw, { mode: 0o600 });
  const state = new ProtectedStateDirectory(join(disk, 'machine-agent')), identity = await MachineIdentity.loadOrCreate(state);
  await state.create('identity', 'assignment.json', JSON.stringify({ machineId: identity.machineId, computerId: randomUUID(), userId: randomUUID(), assignmentGeneration: 1 }));
  const definition = new URL('../../../deploy/compose/compose.yaml', import.meta.url);
  const deployed = await readFile(definition);
  const lf = deployed.toString('utf8').replaceAll('\r\n', '\n');
  const definitionBytes = lineEnding === undefined ? deployed : Buffer.from(lineEnding === 'lf' ? lf : lf.replaceAll('\n', '\r\n'));
  const composeFile = join(f.root, 'compose.yaml'); await writeFile(composeFile, definitionBytes, { flag: 'wx', mode: 0o600 });
  assert(Object.values(MACHINE_COMPOSE_DEFINITION_SHA256).some(sha => sha === publisherDigest(definitionBytes)));
  const request: MachineComposeUpdateRequest = { version: 1, operationId: randomUUID(), project: 'gaia-compose-owning', composeFile,
    configurationDirectory: input, configurationSha256: publisherDigest(Buffer.from(raw)), filesystemUuid: configuration.disk.filesystemUuid,
    machineId: identity.machineId, daemonId: 'owning-daemon', oldContainerId: '1'.repeat(64), oldImageId: oldImage,
    oldStartedAt: '2026-11-01T00:00:00.000000000Z', oldFinishedAt: '2026-11-01T00:01:00.000000000Z', oldRestartCount: 0,
    previous: { directory: source, intent: previousIntent }, target: { directory: f.distribution, intent: f.intent }, expiresAt: new Date(Date.now() + 90_000).toISOString() };
  const mounts = [['/var/run/docker.sock', '/var/run/docker.sock', true], [disk, disk, true], [input, '/etc/gaia/workspace-machine-agent', true],
    ['/run/gaia-workspace-machine-agent', '/run/gaia-workspace-machine-agent', true],
    ['/var/lib/gaia-machine-installations', '/var/lib/gaia-machine-installations', false], ['/run/udev/data', '/run/udev/data', false]]
    .map(([Source, Destination, RW]) => ({ Source, Destination, RW, Type: 'bind', Propagation: 'rprivate' }));
  const make = async (id: string, image: string, status: string): Promise<Docker.ContainerInspectInfo> => {
    const parent = join(f.root, 'containers', id); await mkdir(parent, { recursive: true, mode: 0o700 });
    const HostnamePath = join(parent, 'hostname'); await writeFile(HostnamePath, id.slice(0, 12) + '\n', { mode: 0o644 });
    return { Id: id, Image: image, Name: '/gaia-compose-owning-agent-1', Created: '2026-11-01T00:00:00.000000000Z', HostnamePath,
      RestartCount: 0, Mounts: mounts,
      Config: { Hostname: id.slice(0, 12), Image: image, User: '0:0', WorkingDir: '/opt/gaia', Entrypoint: ['node', '/opt/gaia/apps/workspace-machine-agent/dist/index.js'], Cmd: [],
        Labels: { 'com.docker.compose.project': request.project, 'com.docker.compose.service': 'agent', 'com.docker.compose.oneoff': 'False' } },
      HostConfig: { ReadonlyRootfs: true, Privileged: false, PidMode: '', NetworkMode: request.project + '_default', Init: true,
        RestartPolicy: { Name: 'no', MaximumRetryCount: 0 }, PidsLimit: 128, Memory: 256 * 1024 * 1024, NanoCpus: 500_000_000,
        CapDrop: ['ALL'], CapAdd: ['CHOWN', 'FOWNER', 'DAC_OVERRIDE'], SecurityOpt: ['no-new-privileges:true'], PortBindings: {}, Tmpfs: {} },
      State: { Running: false, Restarting: false, Paused: false, OOMKilled: false, Status: status, Pid: 0, ExitCode: 0, Error: '',
        StartedAt: request.oldStartedAt, FinishedAt: request.oldFinishedAt } } as unknown as Docker.ContainerInspectInfo;
  };
  const old = await make(request.oldContainerId, oldImage, 'exited'), target = await make('2'.repeat(64), manifest.imageId, 'created');
  const targetHostnamePath = target.HostnamePath; target.HostnamePath = '';
  old.Config.Labels['com.docker.compose.config-hash'] = 'a'.repeat(64); old.Config.Labels['com.docker.compose.project.config_files'] = request.composeFile;
  target.Config.Labels['com.docker.compose.config-hash'] = 'b'.repeat(64); target.Config.Labels['com.docker.compose.project.config_files'] = request.composeFile;
  let active = old;
  let logSource: Buffer | Readable = Buffer.from('original stopped agent log\n');
  const calls: string[] = [];
  mock.method(Docker.prototype, 'info', async () => ({ ID: request.daemonId, OSType: 'linux', Architecture: f.intent.architecture.split('/')[1], SecurityOptions: [] }));
  mock.method(Docker.prototype, 'version', async () => ({ ApiVersion: '1.45' }));
  mock.method(Docker.prototype, 'getImage', () => ({ inspect: async () => ({ Id: manifest.imageId, Os: 'linux', Architecture: f.intent.architecture.split('/')[1] }) }));
  mock.method(Docker.prototype, 'listContainers', async () => [{ Id: active.Id }]);
  mock.method(Docker.prototype, 'getContainer', (id: string) => ({ inspect: async () => {
    assert.equal(id, active.Id);
    if (active === target && target.State.Running) {
      let bindingRaw: string | undefined;
      try { bindingRaw = await readFile(join(directory, 'started-binding.json'), 'utf8'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      if (bindingRaw !== undefined) {
        const binding = JSON.parse(bindingRaw), raw = await readFile(join(input, 'maintenance-pending.json'), 'utf8');
        const guard = JSON.parse(raw), local = { ...binding.hostname, path: '/etc/hostname' };
        assert.equal(guard.hostname, null); assert.equal(binding.pendingSha256, digest(guard));
        assert.doesNotThrow(() => assertComposeStartupBinding(raw, bindingRaw!, target, local, binding.hostname.bytes, request.configurationSha256));
        assert.throws(() => assertComposeStartupBinding(raw, bindingRaw!, target, { ...local, identity: 'copied-same-hostname' }, binding.hostname.bytes, request.configurationSha256));
        assert.throws(() => assertComposeStartupBinding(raw, bindingRaw!, { ...target, Id: 'f'.repeat(64) }, local, binding.hostname.bytes, request.configurationSha256));
        assert.throws(() => assertComposeStartupBinding(raw, bindingRaw!, target, local, 'spoofed\n', request.configurationSha256));
        assert.throws(() => assertComposeStartupBinding(raw, bindingRaw!, target, local, binding.hostname.bytes, 'f'.repeat(64)));
        const held = canonical({ pendingSha256: digest(guard), startedBindingSha256: digest(binding), targetId: target.Id, pid: 2, birth: '123' });
        try { await writeFile(join(directory, 'startup-held.json'), held, { flag: 'wx', mode: 0o600 }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          assert.equal(await readFile(join(directory, 'startup-held.json'), 'utf8'), held); }
      }
    }
    return structuredClone(active);
  },
    logs: async () => logSource }));
  mock.method(RetainedDataDisk.prototype, 'verify', async () => ({ ...configuration.disk, mountId: 42, device: '8:1', availableBytes: 1_000_000_000n, observedAt: new Date().toISOString() }));
  const policyBefore = { ...MACHINE_PUBLISHER_POLICY };
  Object.assign(MACHINE_PUBLISHER_POLICY, { authority: f.locations.authority, policy: f.locations.policy, floor: f.locations.floor });
  const directory = join(input, 'release-history', request.operationId + '.compose');
  const command: ComposeCommand = async (args, env) => {
    const phase = args.includes('config') ? 'config' : args.includes('up') ? 'create' : 'start'; calls.push(phase);
    assert.equal(env.DOCKER_HOST, undefined);
    if (phase === 'config' && args.includes('--hash')) return { code: 0, signal: null, stdout: 'agent ' + (env.GAIA_MACHINE_AGENT_IMAGE === oldImage ? 'a' : 'b').repeat(64) + '\n' };
    assert.equal(env.GAIA_MACHINE_AGENT_IMAGE, manifest.imageId);
    if (phase === 'config') return { code: 0, signal: null, stdout: JSON.stringify({ services: { agent: { image: manifest.imageId } } }) };
    const guard = JSON.parse(await readFile(join(input, 'maintenance-pending.json'), 'utf8'));
    if (phase === 'create') { assert.equal(guard.status, 'selection-pending'); active = target; }
    else {
      assert.equal(guard.targetId, target.Id); assert.equal(guard.targetSha256, digest(composeContainerBinding(target, false)));
      assert.equal(target.HostnamePath, ''); assert.equal(guard.hostname, null);
      // Actual Docker exposes its per-container hostname file only after start.
      target.HostnamePath = targetHostnamePath;
      target.State.Running = true; target.State.Status = 'running'; target.State.Pid = 123;
      target.State.StartedAt = new Date().toISOString();
    }
    return { code: 0, signal: null, stdout: '' };
  };

  return { f, request, old, target, calls, command, directory, setLogs(source: Buffer | Readable) { logSource = source; },
    cleanup() { Object.assign(MACHINE_PUBLISHER_POLICY, policyBefore); mock.restoreAll(); } };
}

test('explicit Compose request closes fields and cannot inject a command, override or change the ordinary install operands', () => {
  assert.throws(() => parseMachineComposeUpdateRequest('{}'));
  assert.throws(() => parseMachineComposeUpdateRequest(JSON.stringify({ version: 1, command: 'docker pull arbitrary' })));
});

test('actual created-empty hostname prefix starts denial-only, binds the real started inode, then consumes signed image selection', publisherNativeOptions, async () => {
  const f = await fixture();
  try {
    const result = await updateMachineComposeImage(f.request, f.command);
    assert.deepEqual(f.calls, ['config', 'config', 'config', 'create', 'start']); assert.equal(result.backendReadiness, 'NOT_OBSERVED');
    assert.equal(result.targetContainerId, f.target.Id); assert.equal(result.imageId, f.target.Image);
    await assert.rejects(readFile(join(f.request.configurationDirectory, 'maintenance-pending.json')), { code: 'ENOENT' });
    const selected = JSON.parse(await readFile(join(f.directory, 'selected.json'), 'utf8'));
    const retired = JSON.parse(await readFile(join(f.directory, 'retired-pending.json'), 'utf8'));
    assert.equal(selected.pendingSha256, digest(retired)); assert.equal(retired.targetId, f.target.Id);
    assert.equal(retired.hostname, null);
    const binding = JSON.parse(await readFile(join(f.directory, 'started-binding.json'), 'utf8'));
    const held = JSON.parse(await readFile(join(f.directory, 'startup-held.json'), 'utf8'));
    assert.equal(binding.hostname.path, f.target.HostnamePath); assert.equal(held.startedBindingSha256, digest(binding));
    assert.equal(await readFile(join(f.directory, 'old-container.logs'), 'utf8'), 'original stopped agent log\n');
  } finally { f.cleanup(); }
});

for (const lineEnding of ['lf', 'crlf'] as const) {
  test(`consumes the exact shipped ${lineEnding} Compose definition`, publisherNativeOptions, async () => {
    const f = await fixture(lineEnding);
    try {
      assert.equal(publisherDigest(await readFile(f.request.composeFile)), MACHINE_COMPOSE_DEFINITION_SHA256[lineEnding]);
      const result = await updateMachineComposeImage(f.request, f.command);
      assert.equal(result.targetContainerId, f.target.Id);
    } finally { f.cleanup(); }
  });
}

test('native capacity policy configuration refuses the Compose update before effects', publisherNativeOptions, async () => {
  const f = await fixture();
  try {
    const input = f.request.configurationDirectory, path = join(input, 'config.json');
    const config = JSON.parse(await readFile(path, 'utf8'));
    const raw = JSON.stringify({ ...config, pendingCapacityPolicyHandoff: true, nativeCapacityPolicySha256: 'a'.repeat(64) }) + '\n';
    await writeFile(path, raw);
    f.request.configurationSha256 = publisherDigest(Buffer.from(raw));
    await assert.rejects(updateMachineComposeImage(f.request, f.command), /configuration is invalid|capacity policy requires the native installer/i);
    assert.deepEqual(f.calls, []);
    await assert.rejects(readFile(join(input, 'maintenance-pending.json')), { code: 'ENOENT' });
  } finally { f.cleanup(); }
});

test('foreign staging bytes leave the original denial in place without starting the target', publisherNativeOptions, async () => {
  const f = await fixture();
  try {
    const input = f.request.configurationDirectory;
    const stagingPath = join(input, '.compose-' + f.request.operationId + '-maintenance-pending.json');
    const command: ComposeCommand = async (...args) => {
      const result = await f.command(...args);
      if (args[0].includes('up')) await writeFile(stagingPath, 'foreign\n', { flag: 'wx', mode: 0o600 });
      return result;
    };
    await assert.rejects(updateMachineComposeImage(f.request, command), { code: 'EEXIST' });
    assert.deepEqual(f.calls, ['config', 'config', 'config', 'create']);
    assert.equal(await readFile(stagingPath, 'utf8'), 'foreign\n');
    assert.equal(await readFile(join(input, 'maintenance-pending.json'), 'utf8'),
      await readFile(join(f.directory, 'selection-pending.json'), 'utf8'));
  } finally { f.cleanup(); }
});

test('mount order may change at the actual old/create/start and guest startup boundaries', publisherNativeOptions, async () => {
  const f = await fixture();
  try {
    const command: ComposeCommand = async (...args) => {
      const result = await f.command(...args);
      if (args[0].includes('--hash') && args[1].GAIA_MACHINE_AGENT_IMAGE === f.target.Image)
        f.old.Mounts = [...f.old.Mounts].reverse();
      if (args[0].includes('up')) f.target.Mounts = [...f.target.Mounts].reverse();
      if (args[0].includes('start')) f.target.Mounts = [...f.target.Mounts.slice(1), f.target.Mounts[0]];
      return result;
    };
    const result = await updateMachineComposeImage(f.request, command);
    assert.equal(result.targetContainerId, f.target.Id);
    assert.deepEqual(f.calls, ['config', 'config', 'config', 'create', 'start']);
    const permitRaw = await readFile(join(f.directory, 'retired-pending.json'), 'utf8');
    const bindingRaw = await readFile(join(f.directory, 'started-binding.json'), 'utf8');
    const binding = JSON.parse(bindingRaw);
    assert.doesNotThrow(() => assertComposeStartupBinding(permitRaw, bindingRaw,
      { ...f.target, Mounts: [...f.target.Mounts].reverse() }, binding.hostname, binding.hostname.bytes, f.request.configurationSha256));
  } finally { f.cleanup(); }
});

test('canonical mount bindings retain every field and reject repeated destinations', publisherNativeOptions, async () => {
  const f = await fixture();
  try {
    const original = composeContainerBinding(f.old);
    assert.deepEqual(composeContainerBinding({ ...f.old, Mounts: [...f.old.Mounts].reverse() }), original);
    const spellings = { ...f.old, Mounts: [
      { ...f.old.Mounts[0], Destination: '/mount/\u00e9' },
      { ...f.old.Mounts[1], Destination: '/mount/e\u0301' },
    ] };
    assert.deepEqual(composeContainerBinding(spellings), composeContainerBinding({ ...spellings, Mounts: [...spellings.Mounts].reverse() }));
    const changes = [{ Type: 'volume' }, { Source: '/another-source' }, { Destination: '/another-target' },
      { RW: false }, { Propagation: 'rshared' }] satisfies Array<Partial<Docker.ContainerInspectInfo['Mounts'][number]>>;
    for (const change of changes) {
      const changed = structuredClone(f.old); changed.Mounts[0] = { ...changed.Mounts[0], ...change };
      assert.notDeepEqual(composeContainerBinding(changed), original);
    }
    const duplicate = structuredClone(f.old); duplicate.Mounts.push({ ...duplicate.Mounts[0] });
    assert.throws(() => composeContainerBinding(duplicate), /Duplicate Compose mount destination/);
  } finally { f.cleanup(); }
});

for (const capabilities of [
  ['CAP_CHOWN', 'CAP_DAC_OVERRIDE', 'CAP_FOWNER'],
  ['FOWNER', 'CAP_DAC_OVERRIDE', 'CHOWN'],
]) {
  test(`consumes the exact Docker capability set with aliases ${capabilities.join(',')}`, publisherNativeOptions, async () => {
    const f = await fixture();
    try {
      f.old.HostConfig.CapAdd = [...capabilities]; f.target.HostConfig.CapAdd = [...capabilities];
      const result = await updateMachineComposeImage(f.request, f.command);
      assert.equal(result.targetContainerId, f.target.Id);
      assert.deepEqual(f.calls, ['config', 'config', 'config', 'create', 'start']);
      const retained = JSON.parse(await readFile(join(f.directory, 'old-container.json'), 'utf8'));
      assert.deepEqual(retained.binding.policy.capAdd, capabilities);
    } finally { f.cleanup(); }
  });
}

for (const capabilities of [
  ['CAP_CHOWN', 'CAP_DAC_OVERRIDE', 'CAP_FOWNER', 'CAP_FOWNER'],
  ['CHOWN', 'CAP_CHOWN', 'CAP_DAC_OVERRIDE', 'CAP_FOWNER'],
  ['CAP_CHOWN', 'CAP_DAC_OVERRIDE', 'CAP_FOWNER', 'CAP_SYS_ADMIN'],
  ['CAP_CHOWN', 'CAP_DAC_OVERRIDE', 'CAP_SETUID'],
  ['CAP_CHOWN', 'CAP_DAC_OVERRIDE'],
  ['CAP_CAP_CHOWN', 'CAP_DAC_OVERRIDE', 'CAP_FOWNER'],
  ['cap_chown', 'CAP_DAC_OVERRIDE', 'CAP_FOWNER'],
]) {
  test(`refuses nonexact or duplicate Docker capabilities ${capabilities.join(',')} before history or effects`, publisherNativeOptions, async () => {
    const f = await fixture();
    try {
      f.old.HostConfig.CapAdd = [...capabilities];
      await assert.rejects(updateMachineComposeImage(f.request, f.command));
      assert.deepEqual(f.calls, []);
      await assert.rejects(readFile(join(f.request.configurationDirectory, 'maintenance-pending.json')), { code: 'ENOENT' });
      await assert.rejects(readdir(f.directory), { code: 'ENOENT' });
    } finally { f.cleanup(); }
  });
}

for (const change of ['image', 'mount', 'definition', 'source-birth', 'revoked-publisher'] as const) {
  test(`refuses ${change} at the owning boundary without starting another image`, publisherNativeOptions, async () => {
    const f = await fixture();
    try {
      if (change === 'image') f.target.Image = 'sha256:' + 'c'.repeat(64);
      if (change === 'mount') f.old.Mounts[0].Source = '/wrong.sock';
      if (change === 'definition') await writeFile(f.request.composeFile, 'services: {}\n');
      if (change === 'source-birth') f.old.State.StartedAt = '2026-11-02T00:00:00Z';
      if (change === 'revoked-publisher') await writePolicy(f.f, { revokedManifestSha256: [f.f.descriptor.manifest.sha256] });
      await assert.rejects(updateMachineComposeImage(f.request, f.command)); assert(!f.calls.includes('start'));
    } finally { f.cleanup(); }
  });
}

test('policy mutation during original create and uncertain Docker start preserve the pending prefix without rollback/retry', publisherNativeOptions, async () => {
  for (const fault of ['policy', 'start'] as const) {
    const f = await fixture();
    try {
      const command: ComposeCommand = async (...args) => {
        const result = await f.command(...args);
        if (fault === 'policy' && args[0].includes('up')) await chmod(f.f.locations.policy, 0o644);
        if (fault === 'start' && args[0].includes('start')) return { code: null, signal: 'SIGTERM', stdout: '' };
        return result;
      };
      await assert.rejects(updateMachineComposeImage(f.request, command));
      assert.equal(f.calls.filter(x => x === 'create').length, 1); assert.equal(f.calls.filter(x => x === 'start').length, fault === 'start' ? 1 : 0);
      assert.equal(JSON.parse(await readFile(join(f.request.configurationDirectory, 'maintenance-pending.json'), 'utf8')).operationId, f.request.operationId);
      assert(!(await readdir(f.directory)).includes('cleared.json'));
    } finally { f.cleanup(); }
  }
});

test('full original stopped logs are drained and oversize refuses before any Compose selection or denial-marker publication', publisherNativeOptions, async () => {
  const f = await fixture(); let ended = false;
  try {
    const chunk = Buffer.alloc(1024 * 1024);
    const logs = Readable.from((function* () { for (let at = 0; at < MACHINE_COMPOSE_SOURCE_LOG_LIMIT; at += chunk.length) yield chunk; yield Buffer.from('original-tail'); })());
    logs.once('end', () => { ended = true; }); f.setLogs(logs);
    await assert.rejects(updateMachineComposeImage(f.request, f.command), /logs exceed/);
    assert(ended); assert.deepEqual(f.calls, []);
    await assert.rejects(readFile(join(f.request.configurationDirectory, 'maintenance-pending.json')), { code: 'ENOENT' });
    assert(!(await readdir(f.directory)).includes('old-container.json'));
  } finally { f.cleanup(); }
});

test('supported rotated-profile logs above the old2MiB limit are retained completely before image selection', publisherNativeOptions, async () => {
  const f = await fixture();
  try {
    const chunk = Buffer.alloc(1024 * 1024, 42); f.setLogs(Readable.from([chunk, chunk, chunk]));
    await updateMachineComposeImage(f.request, f.command);
    const logs = await readFile(join(f.directory, 'old-container.logs'));
    const record = JSON.parse(await readFile(join(f.directory, 'old-container.json'), 'utf8'));
    assert.equal(logs.length, 3 * chunk.length); assert.equal(record.logsBytes, logs.length);
    assert.equal(record.logsSha256, publisherDigest(logs));
  } finally { f.cleanup(); }
});

test('pre-agent startup remains denied after parent loss or a missing clear commit and rejects foreign retirement bytes', publisherNativeOptions, async () => {
  const f = await publisherFixture(), input = join(f.root, 'startup-input'); await mkdir(input, { mode: 0o700 });
  const op = randomUUID(), directory = join(input, 'release-history', op + '.compose'); await mkdir(directory, { recursive: true, mode: 0o700 });
  const value = { version: 1, kind: 'machine-compose-image-update', operationId: op, requestSha256: 'a'.repeat(64),
    expiresAt: new Date(Date.now() + 200).toISOString(), project: 'owning', daemonId: 'daemon', configurationSha256: 'b'.repeat(64),
    targetId: 'c'.repeat(64), targetImage: 'sha256:' + 'd'.repeat(64), targetSha256: 'e'.repeat(64),
    hostname: null };
  let checks = 0;
  await writeFile(join(input, 'maintenance-pending.json'), canonical(value), { mode: 0o600 });
  await assert.rejects(waitForComposePendingRetirement(input, canonical(value), async () => { checks++; }), /expired/);
  assert(checks > 0);
  value.expiresAt = new Date(Date.now() + 5000).toISOString();
  const raw = canonical(value); await writeFile(join(input, 'maintenance-pending.json'), raw, { mode: 0o600 });
  const renamed = join(directory, 'retired-pending.json');
  const { rename } = await import('node:fs/promises'); await rename(join(input, 'maintenance-pending.json'), renamed);
  await writeFile(renamed, canonical({ ...value, requestSha256: 'f'.repeat(64) }), { mode: 0o600 });
  await assert.rejects(waitForComposePendingRetirement(input, raw, async () => {}));
  await writeFile(renamed, raw, { mode: 0o600 });
  let returned = false;
  const waiting = waitForComposePendingRetirement(input, raw, async () => {}).then(() => { returned = true; });
  // Match the publisher's atomic handoff. The polling reader must never see a partially written file.
  const authorize = async () => {
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(returned, false);
    const staged = join(directory, 'clear-authorized.tmp');
    await writeFile(staged, canonical({ pendingSha256: digest(value), targetId: value.targetId }), { flag: 'wx', mode: 0o600 });
    await rename(staged, join(directory, 'clear-authorized.json'));
  };
  await Promise.all([waiting, authorize()]);
  assert(returned);
});

test('missing or foreign actual started-binding never permits pre-agent progress', publisherNativeOptions, async () => {
  for (const foreign of [false, true]) {
    const f = await publisherFixture(), input = join(f.root, 'waiting-input'); await mkdir(input, { mode: 0o700 });
    const operationId = randomUUID(), directory = join(input, 'release-history', operationId + '.compose');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const value = { version: 1, kind: 'machine-compose-image-update', operationId, requestSha256: 'a'.repeat(64),
      expiresAt: new Date(Date.now() + (foreign ? 5000 : 200)).toISOString(), project: 'owning', daemonId: 'daemon', configurationSha256: 'b'.repeat(64),
      targetId: 'c'.repeat(64), targetImage: 'sha256:' + 'd'.repeat(64), targetSha256: 'e'.repeat(64), hostname: null };
    const raw = canonical(value); await writeFile(join(input, 'maintenance-pending.json'), raw, { mode: 0o600 });
    if (foreign) await writeFile(join(directory, 'started-binding.json'), canonical({ version: 1, pendingSha256: 'f'.repeat(64),
      targetId: value.targetId, targetSha256: 'e'.repeat(64), startedAt: new Date().toISOString(), restartCount: 0,
      hostname: { path: '/var/lib/docker/containers/' + value.targetId + '/hostname', identity: 'fixture-inode', bytes: 'c'.repeat(12) + '\n' } }), { mode: 0o600 });
    await assert.rejects(waitForComposeStartedBinding(input, raw, async () => {}));
    assert.equal(await readFile(join(input, 'maintenance-pending.json'), 'utf8'), raw);
    assert(!(await readdir(directory)).includes('startup-held.json'));
  }
});
