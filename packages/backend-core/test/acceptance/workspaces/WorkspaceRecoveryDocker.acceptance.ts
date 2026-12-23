import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { VncPasswordCacheInMemory } from '../../../src/core/infrastructure/ai/tools/implementations/workspace-gui/cache/VncPasswordCacheInMemory.js';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import Docker from 'dockerode';
import createKnex, { type Knex } from 'knex';
import { WebSocketServer } from 'ws';
import type { ConfigService } from '@gaia-framework/config';
import { up as createWorkspaceTable } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20260221025678_create_workspace_runs_table.js';
import { up as addDurableWorkspaces } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261019000100_add_durable_workspaces.js';
import { up as addPlacement } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000100_add_workspace_execution_placement.js';
import { KnexWorkspaceRunDao } from '../../../src/modules/workspaces/infrastructure/persistence/dao/knex/KnexWorkspaceRunDao.js';
import { KnexDurableWorkspaceRepository } from '../../../src/modules/workspaces/infrastructure/persistence/dao/knex/KnexDurableWorkspaceRepository.js';
import { WorkspaceRunRepositoryImpl } from '../../../src/modules/workspaces/infrastructure/persistence/repositories/WorkspaceRunRepositoryImpl.js';
import { KnexMediaReferenceRecorder } from '../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import { DurableWorkspaceService } from '../../../src/modules/workspaces/application/services/DurableWorkspaceService.js';
import { WorkspaceRunAppServiceImpl } from '../../../src/modules/workspaces/application/services/WorkspaceRunAppServiceImpl.js';
import { WorkspaceLifecycleController } from '../../../src/modules/workspaces/infrastructure/api/WorkspaceLifecycleController.js';
import { DockerWorkspaceRunnerProviderService } from '../../../src/modules/workspaces/infrastructure/providers/docker/DockerWorkspaceRunnerProviderService.js';
import { JwtServiceImpl } from '../../../src/modules/auth/infrastructure/services/JwtServiceImpl.js';
import { LocalSocketInvocationRouter } from '../../../src/infrastructure/routing/LocalSocketInvocationRouter.js';
import { ToolInvocationCoordinator } from '../../../src/core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import { createWorkspaceExecutionProfiles } from '../../../src/modules/workspaces/infrastructure/providers/WorkspaceExecutionProfileConfig.js';
import { ProfiledWorkspaceRunnerProviderService } from '../../../src/modules/workspaces/infrastructure/providers/ProfiledWorkspaceRunnerProviderService.js';
import { WorkspaceProviderAdapterResolver } from '../../../src/modules/workspaces/infrastructure/providers/WorkspaceProviderAdapterResolver.js';
import { up as addComputers } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000200_add_computers.js';
import { ComputerAppServiceImpl } from '../../../src/modules/workspaces/application/services/computers/ComputerAppServiceImpl.js';
import { KnexComputerRepository } from '../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import { LocalComputerComputeProvider } from '../../../src/modules/workspaces/infrastructure/providers/docker/LocalComputerComputeProvider.js';
import { workspaceQualificationDocker } from './support/workspaceDockerLabels.js';
import { MinimumWorkloadClock } from './support/MinimumWorkloadClock.js';

const enabled = process.env.GAIA_RUN_DURABLE_WORKSPACE_DOCKER_ACCEPTANCE === 'true';
const suite = enabled ? describe : describe.skip;
const soakSeconds = Number(process.env.GAIA_WORKSPACE_SOAK_SECONDS ?? 0);
const tokenSeconds = Number(process.env.GAIA_WORKSPACE_TOKEN_SECONDS ?? 60);
const profileRouting = process.env.GAIA_WORKSPACE_EXECUTION_PROFILE_ACCEPTANCE === 'true';
const computerRouting = process.env.GAIA_WORKSPACE_COMPUTER_ACCEPTANCE === 'true';

suite('Durable workspace backend Docker acceptance', function () {
  this.timeout((soakSeconds + 240) * 1000);
  let knex: Knex;
  let runs: WorkspaceRunRepositoryImpl;
  let app: WorkspaceRunAppServiceImpl;
  let durable: DurableWorkspaceService;
  const attemptId = randomUUID();
  const provider = new DockerWorkspaceRunnerProviderService(workspaceQualificationDocker(attemptId));
  const coordinator = new ToolInvocationCoordinator();
  const router = new LocalSocketInvocationRouter(coordinator, 'workspace-runner');
  const server = createServer();
  const sockets = new WebSocketServer({ server });
  let ownedId: string | undefined;
  let renewals = 0;
  let connections = 0;
  let lastSocketGeneration = 0;
  let directory: string;
  let failed = true;
  let workloadClock: { startedAt: string; finishedAt?: string; elapsedMs?: number; monotonicMs?: number; commands?: number } | undefined;

  before(async () => {
    const image = process.env.WORKSPACE_EXECUTOR_TEST_IMAGE;
    assert(image, 'Set WORKSPACE_EXECUTOR_TEST_IMAGE to the built candidate image');
    assert(Number.isSafeInteger(soakSeconds) && soakSeconds >= 0);
    assert(Number.isSafeInteger(tokenSeconds) && tokenSeconds >= 60 && tokenSeconds <= 3600);
    directory = await mkdtemp(join(tmpdir(), 'gaia-workspace-profile-'));
    knex = createKnex({ client: 'better-sqlite3', connection: { filename: join(directory, 'workspace.sqlite') }, useNullAsDefault: true });
    await createWorkspaceTable(knex);
    await addDurableWorkspaces(knex);
    await addPlacement(knex);
    await addComputers(knex);
    runs = new WorkspaceRunRepositoryImpl(new KnexWorkspaceRunDao(knex, new KnexMediaReferenceRecorder()));
    const store = new KnexDurableWorkspaceRepository(knex, runs);
    const secret = randomUUID();
    await new Promise<void>(resolve => server.listen(0, '0.0.0.0', resolve));
    const port = (server.address() as AddressInfo).port;
    const values: Record<string, unknown> = {
      'workspace-executor.image': image,
      'workspace-executor.guiImage': process.env.WORKSPACE_EXECUTOR_GUI_TEST_IMAGE,
      'workspace-executor.enabled': true,
      'workspace-executor.provider': 'docker',
      'workspace-executor.durable.enabled': true,
      'workspace-executor.durable.accessTokenSeconds': tokenSeconds,
      'workspace-executor.jwtSecret': secret,
      'workspace-executor.callbackHttpUrl': `http://host.docker.internal:${port}`,
      'workspace-executor.callbackWebSocketUrl': `ws://host.docker.internal:${port}/runner`,
      ...(profileRouting ? {
        'workspace-execution.defaultProfile': 'acceptance-docker',
        'workspace-execution.profiles': { 'acceptance-docker': { provider: 'docker' } },
      } : {}),
    };
    const config = {
      getOptionalBoolean: (key: string) => values[key],
      getOptionalNumber: (key: string) => values[key],
      getOptionalString: (key: string) => values[key],
      getString: (key: string) => values[key],
      getOptional: (key: string) => values[key],
    } as ConfigService;
    const jwt = new JwtServiceImpl();
    const profiles = profileRouting || computerRouting ? createWorkspaceExecutionProfiles(config) : undefined;
    const computers = profiles && computerRouting ? new ComputerAppServiceImpl(new KnexComputerRepository(knex), profiles,
      new LocalComputerComputeProvider(profiles), runs) : undefined;
    const adapters = new WorkspaceProviderAdapterResolver({ docker: () => provider });
    const adapter = profiles ? new ProfiledWorkspaceRunnerProviderService(profiles, 'docker',
      (engine, profile) => adapters.resolve(engine, profile)) : provider;
    const vnc = new VncPasswordCacheInMemory();
    durable = new DurableWorkspaceService(runs, store, adapter, config, jwt, {
      getRunState() { return Promise.resolve({ conversationId: 'acceptance-conversation', status: 'running' }); },
    }, vnc, undefined, undefined, profiles);
    app = new WorkspaceRunAppServiceImpl(runs, jwt, config, vnc, adapter, durable, undefined, profiles, computers);
    const lifecycle = new WorkspaceLifecycleController(app);
    const http = express();
    http.use(express.json());
    http.post('/workspaces/runs/:runId/credentials/renew', (req, res) => {
      renewals += 1;
      void lifecycle.renew(req, res);
    });
    server.on('request', http);
    sockets.on('connection', (socket, request) => {
      void (async () => {
        const token = request.headers.authorization?.slice('Bearer '.length) ?? '';
        const run = await app.verifyRunTokenAndGetRun(token, 'standard-socket');
        assert.equal(request.headers['x-gaia-workspace-protocol'], run.durable ? '2' : undefined);
        assert.equal(request.headers['x-gaia-workspace-generation'], run.durable ? String(run.generation) : undefined);
        const wrapper = {
          connectionId: randomUUID(), userId: run.userId, route: 'runner', runId: run.id,
          send: (message: string) => socket.send(message),
          on: socket.on.bind(socket),
          close: (code?: number, reason?: string) => socket.close(code, reason),
          assertAuthorized: async () => { await app.verifyRunTokenAndGetRun(token); },
        };
        await router.register(run.id, wrapper);
        connections += 1;
        lastSocketGeneration = run.generation ?? 0;
        socket.on('message', bytes => {
          const response = JSON.parse(bytes.toString());
          coordinator.settle(response.id, response.success, response.success ? response.payload : response.error, 'workspace-runner');
        });
        socket.on('close', () => { void router.unregister(run.id, wrapper); });
      })().catch(() => socket.close(1008, 'Unauthorized'));
    });

    const result = await app.startRun({
      userId: 'acceptance-owner', parentRunId: 'acceptance-run-one', conversationId: 'acceptance-conversation',
      runnerImage: image, runnerProvider: 'docker', durable: true,
    });
    ownedId = result.run.id;
    assert.equal(result.run.placement?.profileId, profileRouting ? 'acceptance-docker' : computerRouting ? 'local-docker' : undefined);
    assert.equal(Boolean(result.run.computerId), computerRouting);
    if (computers && result.run.computerId) {
      assert.equal((await computers.inspect('acceptance-owner', result.run.computerId)).status, 'ready');
    }
    await waitFor(() => router.isConnected(result.run.id));
    process.send?.({ kind: 'workspace-fixture-ready', attemptId, workspaceId: ownedId, directory });
    failed = false;
  });

  beforeEach(function () { if (failed) this.skip(); });
  afterEach(function () { failed ||= this.currentTest?.state === 'failed'; });

  after(async () => {
    ownedId ??= (await knex?.('workspace_runs').first('id'))?.id;
    const ownedRows: Array<{ id: string }> = await knex?.('workspace_runs').select('id') ?? [];
    for (const { id } of ownedRows) {
      const run = await runs.findById(id);
      if (run && !run.durable) {
        if (run.status === 'running') await app.finishRun(run.id);
      } else if (run && run.status !== 'deleted') {
        await durable.retain(run);
        if (!failed) await durable.delete(id, 'acceptance-owner');
      }
    }
    await router.stop();
    for (const socket of sockets.clients) socket.terminate();
    await new Promise<void>(resolve => sockets.close(() => resolve()));
    await new Promise<void>(resolve => server.close(() => resolve()));
    await knex?.destroy();
    let status = 'PASS';
    if (failed) status = directory
      ? 'FAILED: evidence directory retained; inspect captured SQL and owned storage'
      : 'FAILED_PREFLIGHT: no evidence directory or workspace admission';
    const receipt = { checkedAt: new Date().toISOString(), attemptId, profileRouting, computerRouting, image: process.env.WORKSPACE_EXECUTOR_TEST_IMAGE,
      workspaceId: ownedId, workspaceIds: ownedRows.map(row => row.id), directory, failed, renewals, connections, tokenSeconds, soakSeconds,
      workloadClock,
      status };
    if (directory) await writeFile(join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2));
    console.log(JSON.stringify({ kind: 'workspace-profile-receipt', ...receipt }));
    if (process.connected) process.disconnect();
  });

  it('renews access through the backend and reconnects without losing command state', async () => {
    assert(ownedId);
    await router.invoke({ targetId: ownedId, action: 'write_file', payload: { filePath: 'retained.txt', content: 'retained bytes' }, timeoutMs: 10_000 });
    const initialConnections = connections;
    await waitFor(() => Promise.resolve(renewals > 0 && connections > initialConnections), (tokenSeconds + 15) * 1000);
    const response = await router.invoke({ targetId: ownedId, action: 'read_file', payload: { filePath: 'retained.txt' }, timeoutMs: 10_000 });
    assert(JSON.stringify(response).includes('retained bytes'));
    if (process.env.GAIA_WORKSPACE_INJECT_FAILURE_AFTER_RENEWAL === 'true') assert.fail('Intentional qualification failure to verify evidence retention');
  });

  it('sustains configured real-time credential renewal and command execution', async function () {
    if (soakSeconds === 0) this.skip();
    assert(ownedId);
    if (process.env.GAIA_WORKSPACE_SOAK_HOST_CLOCK === 'true') await synchronizeHostClock();
    const clock = new MinimumWorkloadClock(soakSeconds * 1000);
    workloadClock = { startedAt: clock.startedAtIso };
    console.log(JSON.stringify({ phase: 'workspace-soak-started', ...workloadClock }));
    const initialRenewals = renewals;
    let commands = 0;
    while (clock.remainingMs() > 0) {
      const response = await router.invoke({ targetId: ownedId, action: 'read_file', payload: { filePath: 'retained.txt' }, timeoutMs: 10_000 });
      assert(JSON.stringify(response).includes('retained bytes'));
      commands += 1;
      if (commands % 10 === 0) console.log(JSON.stringify({ phase: 'workspace-soak', commands, renewals, connections, elapsedSeconds: Math.floor(clock.snapshot().elapsedMs / 1000) }));
      await delay(Math.min(60_000, clock.remainingMs()));
    }
    assert(renewals > initialRenewals, 'The real-time soak must cross another credential renewal');
    workloadClock = { ...clock.snapshot(), commands };
    assert(workloadClock.elapsedMs! >= soakSeconds * 1000);
    assert(workloadClock.monotonicMs! >= soakSeconds * 1000);
    console.log(JSON.stringify({ phase: 'workspace-soak-completed', ...workloadClock, renewals, connections }));
  });

  it('keeps simultaneous workspaces on the same Computer with separate retained files', async function () {
    if (!computerRouting) this.skip();
    assert(ownedId);
    const original = await runs.findById(ownedId);
    const extra = await app.startRun({ userId: 'acceptance-owner', parentRunId: 'acceptance-run-two',
      conversationId: 'acceptance-conversation', runnerImage: process.env.WORKSPACE_EXECUTOR_TEST_IMAGE!, runnerProvider: 'docker', durable: true });
    assert.equal(extra.run.computerId, original?.computerId);
    assert.notEqual(extra.run.storageId, original?.storageId);
    await waitFor(() => router.isConnected(extra.run.id));
    await router.invoke({ targetId: extra.run.id, action: 'write_file', payload: { filePath: 'retained.txt', content: 'other workspace bytes' }, timeoutMs: 10_000 });
    const bytes = await router.invoke({ targetId: ownedId, action: 'read_file', payload: { filePath: 'retained.txt' }, timeoutMs: 10_000 });
    assert(JSON.stringify(bytes).includes('retained bytes'));
    assert(!JSON.stringify(bytes).includes('other workspace bytes'));
    await durable.retain(extra.run);
    await durable.delete(extra.run.id, 'acceptance-owner');
  });

  it('replaces compute, replays recorded results, and retains unknown in-flight outcomes', async () => {
    assert(ownedId);
    const original = await runs.findById(ownedId);
    assert(original?.runnerId);
    const commandId = randomUUID();
    const payload = { command: 'printf single >> counter.txt; cat counter.txt' };
    const result = await router.invoke({ targetId: ownedId, action: 'exec', payload, idempotencyKey: commandId, timeoutMs: 10_000 });
    const interrupted = randomUUID();
    await router.invoke({ targetId: ownedId, action: 'exec', payload: { command: 'sleep 180', async: true }, idempotencyKey: interrupted, timeoutMs: 10_000 });
    await new Docker().getContainer(original.runnerId).kill({ signal: 'SIGKILL' });
    await durable.reconcile();
    const replacement = await runs.findById(ownedId);
    assert.equal(replacement?.storageId, original.storageId);
    assert.equal(replacement?.generation, (original.generation ?? 0) + 1);
    await waitFor(async () => await router.isConnected(ownedId!) && lastSocketGeneration === replacement?.generation);

    const replay = await router.invoke({ targetId: ownedId, action: 'exec', payload, idempotencyKey: commandId, timeoutMs: 10_000 });
    assert.deepEqual(replay, result);
    const counter = await router.invoke({ targetId: ownedId, action: 'read_file', payload: { filePath: 'counter.txt' }, timeoutMs: 10_000 });
    assert(!JSON.stringify(counter).includes('singlesingle'));
    const state = await router.invoke<{ status: string }>({ targetId: ownedId, action: 'command_status', payload: { commandId: interrupted }, timeoutMs: 10_000 });
    assert.equal(state.status, 'outcome_unknown');
    await captureHostEvidence('replacement', { commandId: interrupted, status: state.status });
  });

  for (const lost of ['supervisor', 'workload', 'both']) {
    it(`replaces missing containers (${lost}) and releases only the old scratch volumes`, async () => {
      assert(ownedId);
      const original = await runs.findById(ownedId);
      assert(original?.runnerId);
      const name = await checkLocalPair(original.runnerId);
      const docker = new Docker();
      if (lost !== 'workload') await docker.getContainer(original.runnerId).remove({ force: true });
      if (lost !== 'supervisor') await docker.getContainer(name + '-workload').remove({ force: true });
      await durable.reconcile();
      const replacement = await runs.findById(ownedId);
      assert(replacement?.runnerId);
      assert.equal(replacement.generation, (original.generation ?? 0) + 1);
      assert.equal(replacement.storageId, original.storageId);
      assert.equal(replacement.stateStorageId, original.stateStorageId);
      await waitFor(async () => await router.isConnected(ownedId!) && lastSocketGeneration === replacement.generation);
      await checkRemoved(name);
      await checkLocalPair(replacement.runnerId);
      const result = await router.invoke({ targetId: ownedId, action: 'read_file', payload: { filePath: 'retained.txt' }, timeoutMs: 10_000 });
      assert(JSON.stringify(result).includes('retained bytes'));
    });
  }

  it('reattaches retained files to a later Run and deletes storage only explicitly', async () => {
    assert(ownedId);
    await app.onRunTerminal('acceptance-run-one', 'acceptance-owner');
    assert.equal((await runs.findById(ownedId))?.status, 'retained');
    await app.attachRunWorkspaces('acceptance-owner', 'acceptance-conversation', 'acceptance-run-two', [ownedId]);
    const attached = await runs.findById(ownedId);
    await waitFor(async () => await router.isConnected(ownedId!) && lastSocketGeneration === attached?.generation);
    const content = await router.invoke({ targetId: ownedId, action: 'read_file', payload: { filePath: 'retained.txt' }, timeoutMs: 10_000 });
    assert(JSON.stringify(content).includes('retained bytes'));
    await captureHostEvidence('pre-delete');
    await app.onRunTerminal('acceptance-run-two', 'acceptance-owner');
    await app.deleteRetainedRun(ownedId, 'acceptance-owner');
    assert.equal((await runs.findById(ownedId))?.status, 'deleted');
  });

  it('separates temporary runner authority and removes both containers and scratch volumes on finish', async () => {
    const { run } = await app.startRun({ userId: 'acceptance-owner', parentRunId: 'temporary-parent',
      conversationId: 'acceptance-conversation', runnerImage: process.env.WORKSPACE_EXECUTOR_TEST_IMAGE!, runnerProvider: 'docker' });
    await waitFor(() => router.isConnected(run.id));
    assert(run.runnerId);
    const name = await checkLocalPair(run.runnerId);
    const result = await router.invoke({ targetId: run.id, action: 'exec', payload: { command: 'echo local-pair-ready' }, timeoutMs: 10_000 });
    assert(JSON.stringify(result).includes('local-pair-ready'));
    await app.finishRun(run.id);
    await checkRemoved(name);
  });

  for (const durable of [true, false]) {
    it(`finishes a ${durable ? 'durable' : 'temporary'} pair after both containers were removed`, async () => {
      const { run } = await app.startRun({ userId: 'acceptance-owner', parentRunId: 'lost-pair-parent',
        conversationId: 'acceptance-conversation', runnerImage: process.env.WORKSPACE_EXECUTOR_TEST_IMAGE!,
        runnerProvider: 'docker', durable });
      assert(run.runnerId);
      const name = await checkLocalPair(run.runnerId);
      const docker = new Docker();
      await docker.getContainer(run.runnerId).remove({ force: true });
      await docker.getContainer(name + '-workload').remove({ force: true });
      await docker.getVolume(name + '-action').inspect();
      await app.finishRun(run.id);
      await checkRemoved(name);
      if (durable) {
        assert(run.storageId && run.stateStorageId);
        await docker.getVolume(run.storageId).inspect();
        await docker.getVolume(run.stateStorageId).inspect();
        await app.deleteRetainedRun(run.id, run.userId);
      }
    });
  }

  it('serves the desktop from the supervisor and rotates the VNC password on reattach', async function () {
    const image = process.env.WORKSPACE_EXECUTOR_GUI_TEST_IMAGE;
    if (!image) this.skip();
    const { run, vncPassword, vncHostPort } = await app.startRun({ userId: 'acceptance-owner', parentRunId: 'desktop-parent',
      conversationId: 'acceptance-conversation', runnerImage: (await new Docker().getImage(image).inspect()).Id,
      runnerProvider: 'docker', durable: true, requiresGui: true });
    await waitFor(() => router.isConnected(run.id));
    assert(run.runnerId && vncHostPort && vncPassword);
    const name = await checkLocalPair(run.runnerId, true);
    assert.equal(await app.getVncPassword(run.id, 'other-owner'), undefined);
    assert.equal(await app.getVncPassword(run.id, run.userId), vncPassword);
    const invoke = (action: string, payload: object) => router.invoke({ targetId: run.id, action, payload, timeoutMs: 15_000 });
    assert(JSON.stringify(await invoke('gui_display_info', {})).includes('1280'));
    await invoke('gui_move', { x: 300, y: 245 });
    const screenshot = await invoke('gui_screenshot', {});
    assert(JSON.stringify(screenshot).includes('iVBOR'), 'Expected a PNG from the running desktop');
    await app.finishRun(run.id);
    await checkRemoved(name);
    await app.attachRunWorkspaces(run.userId, 'acceptance-conversation', 'desktop-parent-two', [run.id]);
    await waitFor(() => router.isConnected(run.id));
    const newPassword = await app.getVncPassword(run.id, run.userId);
    assert(newPassword && newPassword !== vncPassword);
    assert(JSON.stringify(await invoke('gui_screenshot', {})).includes('iVBOR'));
    await app.finishRun(run.id);
    await app.deleteRetainedRun(run.id, run.userId);
  });

  it('can delete a workspace after upgrade preparation was interrupted before the database switch', async () => {
    const runId = randomUUID();
    const storage = { workspace: 'gaia-workspace-' + runId, state: 'gaia-workspace-state-' + runId };
    const privateState = 'gaia-workspace-private-' + runId;
    const docker = new Docker();
    await provider.prepareStorage(storage);
    try {
      const upgrade = { runId, storage, privateState, image: process.env.WORKSPACE_EXECUTOR_TEST_IMAGE!, gui: false };
      await provider.prepareLocalUpgrade(upgrade, { provider: 'docker' }, new AbortController().signal);
      await docker.getVolume(storage.state).inspect();
      await docker.getVolume(privateState).inspect();
    } finally {
      await provider.deleteStorage(storage);
    }
    for (const name of [storage.workspace, storage.state, privateState]) {
      await assert.rejects(docker.getVolume(name).inspect(), { statusCode: 404 });
    }
  });

  for (const gui of [false, true]) it(`upgrades an older ${gui ? 'desktop' : 'headless'} checkout without trusting old results`, async function () {
    const previous = gui ? process.env.WORKSPACE_EXECUTOR_PREVIOUS_GUI_TEST_IMAGE : process.env.WORKSPACE_EXECUTOR_PREVIOUS_TEST_IMAGE;
    const next = gui ? process.env.WORKSPACE_EXECUTOR_GUI_TEST_IMAGE : process.env.WORKSPACE_EXECUTOR_TEST_IMAGE;
    if (!previous || !next || !ownedId) this.skip();
    const docker = new Docker();
    const id = randomUUID(), commandId = randomUUID();
    const userId = 'acceptance-owner', conversationId = 'acceptance-conversation';
    const oldImage = (await docker.getImage(previous).inspect()).Id;
    const original = await runs.findById(ownedId);
    const storage = { workspace: 'gaia-workspace-' + id, state: 'gaia-workspace-state-' + id };
    await provider.prepareStorage(storage);
    await runs.create({ id, userId, conversationId, parentRunId: 'prior-parent', runnerProvider: 'docker',
      runnerImage: oldImage, durable: true, gui, generation: 2, status: 'retained', storageId: storage.workspace,
      stateStorageId: storage.state, placement: original?.placement, computerId: original?.computerId });
    const hash = createHash('sha256').update(commandId).digest('hex');
    const seed = await docker.createContainer({ Image: oldImage, WorkingDir: '/workspace',
      Cmd: ['sh', '-ec', [
        'mkdir project; cd project; git init -q; echo initial > example; git add example',
        'git -c user.name=Fixture -c user.email=test@example.invalid commit -qm initial',
        'echo unsaved >> example; ln -s example link; mkdir -p /workspace-state/commands',
        'echo \'"/workspace/project"\' > /workspace-state/commands/working-directory.json',
        'echo prior-record > /workspace-state/commands/' + hash + '.json',
      ].join('; ')],
      HostConfig: { NetworkMode: 'none', Mounts: [
        { Type: 'volume', Source: storage.workspace, Target: '/workspace' },
        { Type: 'volume', Source: storage.state, Target: '/workspace-state' },
      ] } });
    try {
      await seed.start();
      assert.equal((await seed.wait()).StatusCode, 0);
    } finally { await seed.remove({ force: true }); }
    await app.attachRunWorkspaces(userId, conversationId, 'upgrade-parent', [id]);
    await waitFor(() => router.isConnected(id));
    const migrated = await runs.findById(id);
    assert(migrated?.runnerId && migrated.stateStorageId);
    assert.equal(migrated.storageId, storage.workspace);
    assert.notEqual(migrated.stateStorageId, storage.state);
    assert.equal(migrated.runnerImage, (await docker.getImage(next).inspect()).Id);
    if (original?.computerId) {
      const binding = await knex('workspace_storage_bindings').where({ workspaceId: id }).first();
      assert.equal(binding.stateStorageRef, migrated.stateStorageId);
      assert.equal(binding.workspaceStorageRef, storage.workspace);
    }
    await docker.getVolume(storage.state).inspect();
    await checkLocalPair(migrated.runnerId, gui);
    if (gui) {
      assert(migrated.vncHostPort && await app.getVncPassword(id, userId));
      const screenshot = await router.invoke({ targetId: id, action: 'gui_screenshot', payload: {}, timeoutMs: 15_000 });
      assert(JSON.stringify(screenshot).includes('iVBOR'));
    }
    const output = await router.invoke({ targetId: id, action: 'exec', payload: {
      command: 'pwd && git status --porcelain && cat link && git log -1 --format=%s',
    }, timeoutMs: 10_000 });
    for (const expected of ['/workspace/project', ' M example', 'unsaved', 'initial']) assert(JSON.stringify(output).includes(expected), expected);
    const prior = await router.invoke<{ status: string }>({ targetId: id, action: 'command_status', payload: { commandId }, timeoutMs: 10_000 });
    assert.equal(prior.status, 'outcome_unknown');
    await app.finishRun(id);
    await app.attachRunWorkspaces(userId, conversationId, 'another-parent', [id]);
    assert.equal((await runs.findById(id))?.stateStorageId, migrated.stateStorageId);
    await waitFor(() => router.isConnected(id));
    const reopened = await router.invoke({ targetId: id, action: 'exec', payload: { command: 'pwd && git status --porcelain && cat link' }, timeoutMs: 10_000 });
    for (const expected of ['/workspace/project', ' M example', 'unsaved']) assert(JSON.stringify(reopened).includes(expected), expected);
    await app.finishRun(id);
    await app.deleteRetainedRun(id, userId);
    for (const name of [storage.workspace, storage.state, migrated.stateStorageId]) {
      await assert.rejects(docker.getVolume(name).inspect(), { statusCode: 404 });
    }
  });

  async function captureHostEvidence(checkpoint: string, uncertainCommand?: { commandId: string; status: string }): Promise<void> {
    if (process.env.GAIA_WORKSPACE_EVIDENCE_HOST_GATE !== 'true') return;
    assert(process.send, 'Independent evidence gate requires an IPC supervisor');
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => { cleanup(); reject(new Error('Independent evidence capture timed out; preserve storage')); }, 15_000);
      const ready = (message: unknown) => {
        if (!message || typeof message !== 'object' || !('kind' in message) || !('checkpoint' in message) || message.checkpoint !== checkpoint) return;
        if (message.kind !== 'workspace-evidence-ready' && message.kind !== 'workspace-evidence-failed') return;
        cleanup();
        if (message.kind === 'workspace-evidence-failed') reject(new Error('Independent evidence capture failed; preserve storage'));
        else resolve();
      };
      const cleanup = () => { clearTimeout(timeout); process.off('message', ready); };
      process.on('message', ready); process.send!({ kind: 'workspace-evidence-capture', checkpoint, workspaceId: ownedId, uncertainCommand });
    });
  }
});

async function synchronizeHostClock(): Promise<void> {
  assert(process.send, 'Host-clock qualification requires an IPC supervisor');
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => { cleanup(); reject(new Error('Host clock handshake timed out')); }, 10_000);
    const ready = (message: unknown) => {
      if (!message || typeof message !== 'object' || !('kind' in message) || message.kind !== 'workspace-host-clock-ready') return;
      cleanup();
      if (process.env.GAIA_WORKSPACE_EVIDENCE_HOST_GATE !== 'true') process.disconnect?.();
      else process.channel?.unref();
      resolve();
    };
    const cleanup = () => { clearTimeout(timeout); process.off('message', ready); };
    process.on('message', ready);
    process.send!({ kind: 'workspace-host-clock-request' });
  });
}

async function checkLocalPair(id: string, gui = false) {
  const docker = new Docker();
  const supervisor = await docker.getContainer(id).inspect();
  const name = supervisor.Name.slice(1);
  assert.equal(supervisor.Id, id);
  const workload = await docker.getContainer(name + '-workload').inspect();
  assert.notEqual(supervisor.Id, workload.Id);
  assert.equal(workload.Config.Env.some(entry => /^(RUN_|BACKEND_|VNC_PASSWORD=)/.test(entry)), false);
  assert.equal(workload.Mounts.some(m => ['/workspace-state', '/var/run/docker.sock'].includes(m.Destination)), false);
  assert.equal(workload.Mounts.find(m => m.Destination === '/workspace')?.RW, true);
  assert.equal(supervisor.Mounts.find(m => m.Destination === '/workspace')?.RW, false);
  if (gui) {
    const display = name + '-display';
    for (const [container, writable] of [[workload, true], [supervisor, false]] as const) {
      const socket = container.Mounts.find(m => m.Destination === '/tmp/.X11-unix');
      assert.equal(socket?.Type, 'volume');
      assert.equal(socket?.Name, display);
      assert.equal(socket?.RW, writable);
      assert(!container.Mounts.some(m => m.Destination === '/tmp'));
    }
    assert.equal((await docker.getVolume(display).inspect()).Labels?.['org.gaia.workspace.pair'], name);
    assert.equal(supervisor.NetworkSettings.Ports['5900/tcp']?.[0]?.HostIp, '127.0.0.1');
    assert(!workload.NetworkSettings.Ports['5900/tcp']);
  }
  return name;
}

async function checkRemoved(name: string) {
  const docker = new Docker();
  const filters = { label: ['org.gaia.workspace.pair=' + name] };
  assert.equal((await docker.listContainers({ all: true, filters })).length, 0);
  assert.equal((await docker.listVolumes({ filters })).Volumes?.length ?? 0, 0);
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(200);
  }
  throw new Error('Workspace acceptance condition timed out');
}
