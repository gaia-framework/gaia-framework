import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:https';
import { readFile, writeFile, mkdtemp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import Docker from 'dockerode';
import WebSocket from 'ws';
import createKnex, { type Knex } from 'knex';
import { MACHINE_MANAGEMENT_SUBPROTOCOL, operationDigest, type MachineOperation } from '@gaia-framework/workspace-machine-protocol';
import { up as initial } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20260221025678_create_workspace_runs_table.js';
import { up as durable } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261019000100_add_durable_workspaces.js';
import { up as placement } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000100_add_workspace_execution_placement.js';
import { up as computers } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000200_add_computers.js';
import { up as machines } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000300_add_machine_identities.js';
import { KnexComputerRepository } from '../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import { KnexMachineIdentityRepository } from '../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/KnexMachineIdentityRepository.js';
import { MachineAuthenticationService } from '../../../src/modules/workspaces/application/services/machines/MachineAuthenticationService.js';
import { Ed25519MachineProofVerifier } from '../../../src/modules/workspaces/infrastructure/security/machines/Ed25519MachineProofVerifier.js';
import { MachineGateway } from '../../../src/modules/workspaces/infrastructure/api/machines/MachineGateway.js';
import { createMachineWebSocketFixture } from '../../support/machines/createMachineWebSocketFixture.js';
import { MachineConnectionService } from '../../../src/modules/workspaces/application/services/machines/MachineConnectionService.js';
import { KnexMachineConnectionRepository } from '../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/connections/KnexMachineConnectionRepository.js';
import { up as connections } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000500_add_machine_connections.js';
import { up as workspacePerformance } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261124000200_workspace_performance.js';
import { up as operations } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000400_add_machine_workspace_operations.js';
import { up as capacityAuthority } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000100_add_machine_capacity_authority.js';
import { up as capacityReports } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000200_add_closed_machine_capacity_reports.js';

const suite = process.env.GAIA_RUN_MACHINE_AUTHORITY_ACCEPTANCE === 'true' ? describe : describe.skip;
suite('Linux machine authority over validated outbound WSS', function() {
  this.timeout(240_000);
  const docker = new Docker(), attemptId = randomUUID();
  const root = fileURLToPath(new URL('../../../../../', import.meta.url));
  const labels = { 'gaia.machine.qualification': attemptId };
  const tag = `gaia-machine-authority:${attemptId}`;
  let directory: string, inputDirectory: string, buildContext: string, knex: Knex, gateway: MachineGateway, server: Server;
  let auth: MachineAuthenticationService, identities: KnexMachineIdentityRepository;
  let rootSockets: ReturnType<typeof createMachineWebSocketFixture>;
  let port: number, machineId: string, volume: Docker.Volume, agent: Docker.Container | undefined;
  let connected = 0, observations = 0, failed = true;
  const containers: string[] = [];
  const capturedObservations: Array<{ machineId: string; operationId: string; requestDigest: string; state: string }> = [];
  const privateRunToken = `authority_negative_access_${randomUUID()}`;
  const privateRefreshToken = `authority_negative_refresh_${randomUUID()}`;

  const run = (command: string, args: string[], cwd = root): Promise<string> => new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { cwd, windowsHide: true });
    let log = '';
    child.stdout.on('data', chunk => { log += chunk; });
    child.stderr.on('data', chunk => { log += chunk; });
    child.once('error', reject);
    child.once('exit', code => {
      const saved = command === 'docker' && args[0] === 'build' ? writeFile(join(directory, 'image-build.log'), log) : Promise.resolve();
      void saved.catch(() => { }).then(() => code === 0 ? resolveRun(log) : reject(new Error(`Qualification process exited ${code}: ${log.slice(-3000)}`)));
    });
  });
  async function waitFor(condition: () => Promise<boolean>, timeout = 20_000) {
    const deadline = Date.now() + timeout;
    while (!await condition()) {
      if (Date.now() >= deadline) {
        throw new Error('Machine authority condition timed out');
      }
      await new Promise(resolveDelay => setTimeout(resolveDelay, 100));
    }
  }
  const command = (action: string) => writeFile(join(inputDirectory, 'command.json'), JSON.stringify({ id: randomUUID(), action }));

  async function startServer(listenPort = 0) {
    server = createServer({ key: await readFile(join(directory, 'server.key')), cert: await readFile(join(directory, 'server.crt')) }, (_req, res) => res.writeHead(404).end());
    server.listen(listenPort, '0.0.0.0');
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address !== 'string');
    port = address.port;
    const audience = `wss://host.docker.internal:${port}/workspace-machines/connect`;
    auth = new MachineAuthenticationService(identities, new KnexComputerRepository(knex), {
      async assertEnrollmentAllowed(computer) {
        assert.equal(computer.placement.profileId, 'authority-fixture');
      }
    }, new Ed25519MachineProofVerifier(), { audience, enrollmentSeconds: 60, credentialSeconds: 2 });
    gateway = new MachineGateway(auth, audience, new MachineConnectionService(new KnexMachineConnectionRepository(knex)), {
      async connected(machine) {
        machineId = machine.id;
        connected++;
      },
      async observation(machine, observation) {
        observations++;
        capturedObservations.push({
          machineId: machine.id, operationId: observation.operationId,
          requestDigest: observation.requestDigest, state: observation.state
        });
      },
    });
    rootSockets = createMachineWebSocketFixture(server, gateway);

    return audience;
  }
  async function startAgent() {
    await command('noop');
    agent = await docker.createContainer({
      name: `gaia-machine-authority-${attemptId}-${containers.length}`, Image: tag, Labels: labels,
      Env: ['GAIA_MACHINE_AUTHORITY_FIXTURE=true'], HostConfig: {
        ReadonlyRootfs: true, CapDrop: ['ALL'], PidsLimit: 128,
        NanoCpus: 1_000_000_000, Memory: 536_870_912, SecurityOpt: ['no-new-privileges'],
        ...(process.platform === 'linux' ? { ExtraHosts: ['host.docker.internal:host-gateway'] } : {}),
        Tmpfs: { '/tmp': 'rw,noexec,nosuid,size=64m' }, Mounts: [
          { Type: 'volume', Source: volume.name, Target: '/qualification-state' },
          { Type: 'bind', Source: inputDirectory, Target: '/qualification-input', ReadOnly: true },
        ]
      }
    });
    containers.push(agent.id);
    await agent.start();
  }
  async function stopAgent() {
    if (!agent) return;
    await command('stop');
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([agent.wait(), new Promise<never>((_resolve, reject) => { deadline = setTimeout(() => reject(new Error('Agent did not stop normally')), 10_000); })])
      .finally(() => clearTimeout(deadline));
    assert.equal(result.StatusCode, 0, 'Agent shutdown must exit zero');
    await writeFile(join(directory, `agent-${containers.length}.log`), await agent.logs({ stdout: true, stderr: true }));
    await agent.remove();
    agent = undefined;
  }

  before(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-machine-authority-'));
    inputDirectory = join(directory, 'input');
    await mkdir(inputDirectory);
    buildContext = JSON.parse(await run(process.execPath, ['apps/workspace-machine-agent/test/prepare-authority-context.ts'])).directory;
    await writeFile(join(directory, 'image-build.log'), await run('docker', ['build', '--build-arg', `QUALIFICATION_ATTEMPT=${attemptId}`, '-t', tag, buildContext]));
    const unit = await docker.createContainer({
      Image: tag, Labels: labels, Cmd: ['node', '--test', '--test-concurrency=2', 'dist/**/*.test.js'],
      HostConfig: {
        ReadonlyRootfs: true, CapDrop: ['ALL'], NetworkMode: 'none', PidsLimit: 128,
        Tmpfs: { '/tmp': 'rw,noexec,nosuid,size=64m' }, SecurityOpt: ['no-new-privileges']
      }
    });
    containers.push(unit.id);
    await unit.start();
    const unitResult = await unit.wait();
    const unitLog = await unit.logs({ stdout: true, stderr: true });
    await writeFile(join(directory, 'linux-state-tests.log'), unitLog);
    const failures = unitLog.toString('utf8').match(/(?:✖ |not ok \d+ - )[^\r\n]{1,200}/g) ?? [];
    assert.equal(unitResult.StatusCode, 0, ['Linux identity, receipt and permission tests failed', ...failures.slice(0, 8)].join('\n'));
    await unit.remove();
    await run(process.env.GAIA_TEST_OPENSSL_PATH ?? (process.platform === 'win32' ? 'C:/Program Files/Git/usr/bin/openssl.exe' : 'openssl'), ['req', '-x509', '-newkey', 'ed25519', '-noenc',
      '-keyout', join(directory, 'server.key'), '-out', join(directory, 'server.crt'), '-days', '1', '-subj', '/CN=gaia-machine-fixture',
      '-addext', 'subjectAltName=DNS:host.docker.internal,DNS:localhost,IP:127.0.0.1']);
    knex = createKnex({ client: 'better-sqlite3', connection: { filename: join(directory, 'authority.sqlite') }, useNullAsDefault: true });
    await initial(knex);
    await durable(knex);
    await placement(knex);
    await computers(knex);
    await machines(knex);
    await operations(knex);
    await connections(knex);
    await workspacePerformance(knex);
    await capacityAuthority(knex);
    await capacityReports(knex);
    identities = new KnexMachineIdentityRepository(knex);
    const audience = await startServer();
    const now = new Date(), computerId = randomUUID();
    await new KnexComputerRepository(knex).create({
      id: computerId, userId: 'authority-owner', name: 'Authority fixture',
      placement: { profileId: 'authority-fixture', profileRevision: 'one', provider: 'docker' }, status: 'stopped',
      revision: 0, assignmentGeneration: 0, createdAt: now, updatedAt: now
    });
    const enrollment = await auth.createEnrollment('qualification-operator', 'authority-owner', computerId);
    await writeFile(join(inputDirectory, 'config.json'), JSON.stringify({ endpoint: audience, ca: await readFile(join(directory, 'server.crt'), 'utf8'), enrollmentToken: enrollment.enrollmentToken }));
    volume = await docker.createVolume({ Name: `gaia-machine-authority-${attemptId}-state`, Labels: labels });
    const bootstrap = await docker.createContainer({
      Image: tag, User: '0', Labels: labels,
      Cmd: ['node', '-e', "const fs=require('fs');fs.chownSync('/qualification-state',1000,1000);fs.chmodSync('/qualification-state',0o700)"],
      HostConfig: {
        NetworkMode: 'none', CapDrop: ['ALL'], CapAdd: ['CHOWN', 'FOWNER'],
        Mounts: [{ Type: 'volume', Source: volume.name, Target: '/qualification-state' }]
      }
    });
    containers.push(bootstrap.id);
    await bootstrap.start();
    assert.equal((await bootstrap.wait()).StatusCode, 0);
    await bootstrap.remove();
    await startAgent();
    await waitFor(async () => connected >= 1);
    failed = false;
  });
  afterEach(function() { failed ||= this.currentTest?.state === 'failed'; });
  async function retainCleanupFailure(error: unknown) {
    failed = true;
    await writeFile(join(directory, 'cleanup-failure.txt'), error instanceof Error ? error.stack ?? error.message : 'Cleanup failed');
    if (agent) await agent.stop({ t: 5 }).catch(() => { });
  }
  function authorityReceipt() {
    return {
      attemptId, directory, status: failed ? 'FAILED: private SQL/state retained' : 'PASS', connected, observations,
      machineId, containers, volume: volume?.name, image: tag, buildContext, terminalAt: new Date().toISOString(),
      limits: ['Real Linux container/WSS authority fixture; no Docker socket or workload execution', 'Not a VM, ext4 disk or workspace-provider qualification', 'No paid requests']
    };
  }

  after(async () => {
    try { if (!failed) await stopAgent(); else if (agent) await agent.stop({ t: 5 }).catch(() => { }); }
    catch (error) { await retainCleanupFailure(error); }
    finally {
      await rootSockets?.adapter.disconnect();
      if (server) await new Promise<void>(resolveClose => server.close(() => resolveClose()));
      await knex?.destroy();
      if (!failed && volume) await docker.getVolume(volume.name).remove();
      const receipt = authorityReceipt();
      if (directory) await writeFile(join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2));
      console.log(JSON.stringify({ kind: 'machine-authority-receipt', ...receipt }));
    }
  });

  it('enrolls once, renews real short-lived credentials and rejects default TLS trust or the wrong server name', async () => {
    await waitFor(async () => connected >= 3);
    const count = await knex('workspace_execution_machines').count({ count: '*' }).first();
    assert.equal(Number(count?.count), 1);
    const expired = await knex('workspace_machine_credentials').where('expiresAt', '<=', new Date()).first();
    assert(expired);
    assert.equal(await identities.verifyCredential({ machineId, epoch: 1, hash: expired.tokenHash, now: new Date() }), null);
    for (const options of [{}, { ca: await readFile(join(directory, 'server.crt'), 'utf8'), servername: 'wrong.example' }]) {
      const socket = new WebSocket(`wss://127.0.0.1:${port}/workspace-machines/connect`, options);
      let opened = false;
      socket.once('open', () => { opened = true; });
      await new Promise<void>(resolveError => socket.once('error', () => resolveError()));
      assert.equal(opened, false);
      socket.terminate();
    }
  });

  it('reconciles duplicate operation identity across agent restart without repeating its fixture effect', async () => {
    const machine = await identities.findMachine(machineId);
    assert(machine);
    const request = {
      version: 1 as const, id: randomUUID(), kind: 'workspace.observe' as const,
      binding: {
        machineId, computerId: machine.computerId, userId: machine.userId, assignmentGeneration: machine.assignmentGeneration,
        workspaceId: randomUUID(), workspaceGeneration: 1
      }
    };
    const operation: MachineOperation = { ...request, requestDigest: operationDigest(request) };
    const previous = observations;
    await gateway.dispatch(machineId, operation);
    await waitFor(async () => observations > previous);
    await gateway.dispatch(machineId, operation);
    await waitFor(async () => observations > previous + 1);
    const connections = connected;
    await stopAgent();
    await startAgent();
    await waitFor(async () => connected > connections);
    await gateway.dispatch(machineId, operation);
    await waitFor(async () => observations > previous + 2);
    const output = await run('docker', ['exec', agent!.id, 'node', '-e', `const fs=require('fs');console.log(fs.readFileSync('/qualification-state/fixture-effects/${operation.id}.effect.json','utf8'))`]);
    assert.equal(JSON.parse(output).count, 1);
    const journal = JSON.parse(await run('docker', ['exec', agent!.id, 'node', '-e', `const fs=require('fs');console.log(fs.readFileSync('/qualification-state/operations/${operation.id}.json','utf8'))`]));
    await writeFile(join(directory, 'operation-reconciliation.json'), JSON.stringify({
      operation, journal,
      effect: JSON.parse(output), observations: capturedObservations.filter(value => value.operationId === operation.id)
    }, null, 2));
    await assert.rejects(gateway.dispatch(machineId, { ...operation, binding: { ...operation.binding, assignmentGeneration: 2 } }));
  });

  it('rejects malformed and unsupported management frames without echoing their contents', async () => {
    const ca = await readFile(join(directory, 'server.crt'), 'utf8');
    for (const frame of ['{PRIVATE_TEST_CONTENT', JSON.stringify({ version: 2, id: randomUUID(), kind: 'machine.authenticate', secret: 'PRIVATE_TEST_CONTENT' })]) {
      const socket = new WebSocket(`wss://127.0.0.1:${port}/workspace-machines/connect`, MACHINE_MANAGEMENT_SUBPROTOCOL, { ca });
      socket.on('error', () => { });
      const messages: string[] = [];
      socket.on('message', data => {
        const text = data.toString();
        messages.push(text);
        if (JSON.parse(text).kind === 'machine.challenge') socket.send(frame);
      });
      await once(socket, 'close');
      assert(messages.some(value => JSON.parse(value).code === 'invalid_message'));
      assert(!messages.join('').includes('PRIVATE_TEST_CONTENT'));
    }
  });

  it('waits for accepted management I/O before reporting a drained shutdown', async () => {
    const machine = await identities.findMachine(machineId);
    assert(machine);
    const request = {
      version: 1 as const, id: randomUUID(), kind: 'workspace.observe' as const,
      binding: {
        machineId, computerId: machine.computerId, userId: machine.userId,
        assignmentGeneration: machine.assignmentGeneration, workspaceId: randomUUID(), workspaceGeneration: 1
      }
    };
    const operation: MachineOperation = { ...request, requestDigest: operationDigest(request) };
    await writeFile(join(inputDirectory, 'drain-operation.json'), JSON.stringify({ id: operation.id }));
    await gateway.dispatch(machineId, operation);
    await waitFor(async () => JSON.parse(await run('docker', ['exec', agent!.id, 'node', '-e',
      `console.log(require('fs').existsSync('/qualification-state/fixture-drain/${operation.id}.json'))`])) === true);
    await command('stop');
    await waitFor(async () => (await agent!.logs({ stdout: true, stderr: true })).toString().includes('machine-fixture-drain-begin'));
    assert.equal((await agent!.inspect()).State.Running, true);
    assert(!(await agent!.logs({ stdout: true, stderr: true })).toString().includes('machine-fixture-drained'));
    await writeFile(join(inputDirectory, 'drain-release.json'), JSON.stringify({ id: operation.id }));
    await stopAgent();
    const connections = connected;
    await startAgent();
    await waitFor(async () => connected > connections);
    await gateway.dispatch(machineId, operation);
    await waitFor(async () => capturedObservations.some(item => item.operationId === operation.id));
    const result = JSON.parse(await run('docker', ['exec', agent!.id, 'node', '-e',
      `const f=require('fs');console.log(JSON.stringify({effect:JSON.parse(f.readFileSync('/qualification-state/fixture-effects/${operation.id}.effect.json')),receipt:JSON.parse(f.readFileSync('/qualification-state/operations/${operation.id}.json'))}))`]));
    assert.equal(result.effect.count, 1);
    assert.equal(result.receipt.state, 'outcome_unknown');
    await writeFile(join(directory, 'management-drain.json'), JSON.stringify({ operationId: operation.id, ...result }, null, 2));
  });

  it('delivers private supervisor authority without persisting it in lifecycle operation receipts', async () => {
    const machine = await identities.findMachine(machineId);
    assert(machine);
    const workspaceId = randomUUID(), image = `sha256:${'a'.repeat(64)}`;
    const request = {
      version: 1 as const, id: randomUUID(), kind: 'workspace.ensure' as const,
      binding: {
        machineId, computerId: machine.computerId, userId: machine.userId,
        assignmentGeneration: machine.assignmentGeneration, workspaceId, workspaceGeneration: 1
      },
      spec: { supervisorImage: image, workloadImage: image, gui: false, cpuMillis: 1000, memoryBytes: 536_870_912 }
    };
    const operation: MachineOperation = { ...request, requestDigest: operationDigest(request) };
    const previous = observations;
    await gateway.dispatch(machineId, operation, {
      workspaceId, generation: 1, token: privateRunToken,
      refreshToken: privateRefreshToken, expiresAt: new Date(Date.now() + 60_000).toISOString(),
      httpUrl: 'https://callback.example.invalid', websocketUrl: 'wss://callback.example.invalid/runner'
    });
    await waitFor(async () => observations > previous);
    const metadata = JSON.parse(await run('docker', ['exec', agent!.id, 'node', '-e',
      `const f=require('fs');const p='/qualification-state';console.log(JSON.stringify({authority:JSON.parse(f.readFileSync(p+'/fixture-authorities/${operation.id}.json','utf8')),receipt:JSON.parse(f.readFileSync(p+'/operations/${operation.id}.json','utf8'))}))`]));
    assert.deepEqual(metadata.authority, { workspaceId, generation: 1, received: true });
    assert.equal(metadata.receipt.operation.requestDigest, operation.requestDigest);
    for (const secret of [privateRunToken, privateRefreshToken]) assert(!JSON.stringify(metadata).includes(secret));
    await writeFile(join(directory, 'private-authority-delivery.json'), JSON.stringify(metadata, null, 2));
  });

  it('reconnects through a control-plane listener restart, rotates keys and stops authenticating after revocation', async () => {
    const connections = connected, oldPort = port;
    await rootSockets.adapter.disconnect();
    await new Promise<void>(resolveClose => server.close(() => resolveClose()));
    await startServer(oldPort);
    await waitFor(async () => connected > connections);
    await command('rotate');
    await waitFor(async () => (await identities.findMachine(machineId))?.credentialEpoch === 2);
    await waitFor(async () => Number((await knex('workspace_machine_credentials').where({ credentialEpoch: 2 }).count({ count: '*' }).first())?.count) > 0);
    await auth.revoke(machineId, 'qualification-operator');
    await waitFor(async () => {
      const logs = await agent!.logs({ stdout: true, stderr: true });
      return logs.toString().includes('"status":"revoked"');
    });
    assert.equal((await identities.findMachine(machineId))?.status, 'revoked');
  });

  it('keeps private keys private and excludes management/Run credentials from environment and logs', async () => {
    assert(agent);
    const metadata = JSON.parse(await run('docker', ['exec', agent.id, 'node', '-e',
      "const f=require('fs');const i=JSON.parse(f.readFileSync('/qualification-state/identity/machine.json','utf8'));console.log(JSON.stringify({machineId:i.machineId,publicKey:i.publicKey,fileMode:f.statSync('/qualification-state/identity/machine.json').mode&511,directoryMode:f.statSync('/qualification-state').mode&511,uid:process.getuid(),platform:process.platform,node:process.version}))"]));
    assert.equal(metadata.fileMode, 0o600);
    assert.equal(metadata.directoryMode, 0o700);
    assert.equal(metadata.uid, 1000);
    assert.equal(metadata.platform, 'linux');
    assert.equal(metadata.publicKey, (await identities.findMachine(machineId))?.publicKey);
    const inspect = await agent.inspect();
    assert.equal(inspect.HostConfig.ReadonlyRootfs, true);
    assert(inspect.HostConfig.CapDrop?.includes('ALL'));
    assert(!inspect.Mounts.some(mount => mount.Destination === '/var/run/docker.sock'));
    assert(!inspect.Config.Env?.some(value => /^(?:RUN_TOKEN|RUN_REFRESH_TOKEN|MACHINE_CREDENTIAL)=/.test(value)));
    const logs = (await agent.logs({ stdout: true, stderr: true })).toString();
    assert(!logs.includes('PRIVATE KEY'));
    assert(!logs.includes('gaia_machine_enrollment_'));
    assert(!logs.includes('gaia_machine_credential_'));
    assert(!logs.includes(privateRunToken));
    assert(!logs.includes(privateRefreshToken));
    await writeFile(join(directory, 'private-state-metadata.json'), JSON.stringify(metadata, null, 2));
  });
});
