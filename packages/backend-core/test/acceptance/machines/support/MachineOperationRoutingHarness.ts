import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, request as httpsRequest, type Server } from 'node:https';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import createKnex, { type Knex } from 'knex';
import Docker from 'dockerode';
import { Container } from 'inversify';
import express from 'express';
import { createConfigService } from '../../../../src/config/config.js';
import CoreTypes from '../../../../src/core/infrastructure/di/types.js';
import { SharedTypes } from '../../../../src/shared/di/types.js';
import { RootTypes } from '../../../../src/infrastructure/di/types.js';
import { registerSocketInvocationRouters } from '../../../../src/infrastructure/di/registerSocketInvocationRouters.js';
import type { SocketInvocationRouterRegistry } from '../../../../src/infrastructure/routing/SocketInvocationRouterRegistry.js';
import type { RoutedSocketInvocationRouter } from '../../../../src/shared/application/services/routing/RoutedSocketInvocationRouter.js';
import { operationDigest, type MachineOperation, type WorkspaceConnectionAuthority } from '@gaia-framework/workspace-machine-protocol';
import { up as initial } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20260221025678_create_workspace_runs_table.js';
import { up as durable } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261019000100_add_durable_workspaces.js';
import { up as placement } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000100_add_workspace_execution_placement.js';
import { up as computers } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000200_add_computers.js';
import { up as machines } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000300_add_machine_identities.js';
import { up as operations } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000400_add_machine_workspace_operations.js';
import { KnexComputerRepository } from '../../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import { WorkspaceMachineOperationService } from '../../../../src/modules/workspaces/application/services/machines/WorkspaceMachineOperationService.js';
import { registerWorkspaceMachineManagement } from '../../../../src/infrastructure/di/registerWorkspaceMachineManagement.js';
import { MachineTypes } from '../../../../src/modules/workspaces/infrastructure/di/machineTypes.js';
import { WorkspaceTypes } from '../../../../src/modules/workspaces/infrastructure/di/types.js';
import { createWorkspaceExecutionProfiles } from '../../../../src/modules/workspaces/infrastructure/providers/WorkspaceExecutionProfileConfig.js';
import { MachineAdministrationRouter } from '../../../../src/modules/workspaces/infrastructure/api/machines/MachineAdministrationRouter.js';
import type { WebSocketUpgradeEndpoint } from '../../../../src/shared/interfaces/WebSocketUpgradeEndpoint.js';
import { ToolInvocationCoordinator } from '../../../../src/core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import { createMachineWebSocketFixture } from '../../../support/machines/createMachineWebSocketFixture.js';
import { up as connections } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000500_add_machine_connections.js';
import { up as workspacePerformance } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261124000200_workspace_performance.js';
import { up as enrollmentArchitecture } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261024000100_bind_machine_enrollment_architecture.js';

import { up as lifecycleLeases } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261024000200_fence_machine_operations_by_workspace_lease.js';
import { up as closedCapacity } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000100_add_machine_capacity_authority.js';

/** Test control plane only. The Linux authority fixture deliberately has no Docker socket or real workload. */
export class MachineOperationRoutingHarness {
  readonly attemptId = randomUUID();
  readonly computerId = randomUUID();
  readonly workspaceId = randomUUID();
  readonly lifecycleLease = { workspaceId: this.workspaceId, owner: randomUUID(), generation: 1 };
  readonly encoded: string[] = [];
  readonly docker = new Docker();
  readonly labels = { 'gaia.machine.routing.qualification': this.attemptId };
  readonly tag = `gaia-machine-routing:${this.attemptId}`;
  readonly root = fileURLToPath(new URL('../../../../../../', import.meta.url));
  directory!: string; input!: string; knex!: Knex; workerKnex!: Knex;
  machineId!: string; worker!: WorkspaceMachineOperationService; router!: RoutedSocketInvocationRouter;
  private readonly routingContainer = new Container();
  private readonly workerContainer = new Container();
  private server!: Server;
  private rootSockets!: ReturnType<typeof createMachineWebSocketFixture>;
  private volume!: Docker.Volume;
  private agent?: Docker.Container;
  private readonly containers: string[] = [];
  private readonly key = randomBytes(32);

  async start(): Promise<void> {
    this.directory = await mkdtemp(join(tmpdir(), 'gaia-machine-routing-'));
    this.input = join(this.directory, 'input');
    await mkdir(this.input);
    const context = JSON.parse(await this.run(process.execPath, ['apps/workspace-machine-agent/test/prepare-authority-context.ts'])).directory as string;
    await this.run('docker', ['build', '--build-arg', `QUALIFICATION_ATTEMPT=${this.attemptId}`, '-t', this.tag, context]);
    await this.run(process.platform === 'win32' ? 'C:/Program Files/Git/usr/bin/openssl.exe' : 'openssl',
      ['req', '-x509', '-newkey', 'ed25519', '-noenc', '-keyout', join(this.directory, 'server.key'), '-out', join(this.directory, 'server.crt'),
        '-days', '1', '-subj', '/CN=machine-routing-fixture', '-addext', 'subjectAltName=DNS:host.docker.internal,IP:127.0.0.1']);
    this.knex = this.connect();
    await this.knex.raw('PRAGMA journal_mode=WAL');
    for (const migrate of [initial, durable, placement, computers, machines, operations, connections, workspacePerformance, enrollmentArchitecture, lifecycleLeases, closedCapacity]) await migrate(this.knex);
    this.workerKnex = this.connect();
    const app = express();
    app.use(express.json());
    this.server = createServer({ key: await readFile(join(this.directory, 'server.key')), cert: await readFile(join(this.directory, 'server.crt')) },
      app);
    this.server.listen(0, '0.0.0.0');
    await once(this.server, 'listening');
    const address = this.server.address();
    assert(address && typeof address !== 'string');
    const audience = `wss://host.docker.internal:${address.port}/workspace-machines/connect`;
    const config = createConfigService({
      nodeEnv: 'test', 'workspace-machines': {
        enabled: true, audience,
        authorityKey: this.key.toString('base64'), enrollmentSeconds: 120, credentialSeconds: 4
      },
      'workspace-execution': {
        defaultProfile: 'machine-routing-fixture', profiles: {
          'machine-routing-fixture': {
            provider: 'docker', machine: {
              architecture: 'linux/amd64',
              supervisorImage: `sha256:${'a'.repeat(64)}`, workloadImage: `sha256:${'b'.repeat(64)}`, cpuMillis: 1000, memoryBytes: 536_870_912
            }
          },
        }
      }
    });
    const profiles = createWorkspaceExecutionProfiles(config), computerRepository = new KnexComputerRepository(this.knex);
    for (const [container, database, hostsApi] of [[this.routingContainer, this.knex, true], [this.workerContainer, this.workerKnex, false]] as const) {
      container.bind(SharedTypes.KnexClient).toConstantValue(database);
      container.bind(WorkspaceTypes.ComputerRepository).toConstantValue(new KnexComputerRepository(database));
      container.bind(WorkspaceTypes.WorkspaceExecutionProfiles).toConstantValue(profiles);
      container.bind(CoreTypes.ToolInvocationCoordinator).toConstantValue(new ToolInvocationCoordinator());
      registerSocketInvocationRouters(container, config);
      registerWorkspaceMachineManagement(container, config, hostsApi);
    }
    this.worker = this.workerContainer.get<WorkspaceMachineOperationService>(MachineTypes.OperationService);
    assert(!this.workerContainer.isBound(SharedTypes.MachineWebSocketUpgradeEndpoint));
    this.router = this.routingContainer.get<RoutedSocketInvocationRouter>(SharedTypes.WorkspaceMachineInvocationRouter);
    const register = this.router.register.bind(this.router);
    this.router.register = async (target, socket) => {
      const send = socket.send.bind(socket);
      socket.send = message => {
        this.encoded.push(message);
        send(message);
      };
      return register(target, socket);
    };
    this.routingContainer.bind(SharedTypes.AuthMiddleware).toConstantValue({
      authenticate: (req: express.Request, res: express.Response, next: express.NextFunction) => {
        if (req.get('authorization') !== 'Bearer routing-operator-fixture') {
          res.sendStatus(401);
          return;
        }
        Object.assign(req, { userId: 'qualification-operator', user: { role: 'admin' } });
        next();
      }
    });
    this.routingContainer.bind(SharedTypes.AdminAuthorizationMiddleware).toConstantValue({ authorize: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next() });
    app.use('/api/v1/workspace-machines', this.routingContainer.get(MachineAdministrationRouter).router);
    this.rootSockets = createMachineWebSocketFixture(this.server, this.routingContainer.get<WebSocketUpgradeEndpoint>(SharedTypes.MachineWebSocketUpgradeEndpoint));
    const now = new Date();
    const profile = profiles.resolveAdmission();
    await computerRepository.create({
      id: this.computerId, userId: 'routing-owner', name: 'Routing fixture',
      placement: { profileId: profile.id, profileRevision: profile.revision, provider: profile.provider },
      status: 'stopped', revision: 0, assignmentGeneration: 0, createdAt: now, updatedAt: now
    });
    assert.equal((await this.operatorRequest({ userId: 'routing-owner', computerId: this.computerId }, false)).status, 401);
    const enrollment = await this.operatorRequest({ userId: 'routing-owner', computerId: this.computerId });
    assert.equal(enrollment.status, 201);
    await writeFile(join(this.input, 'config.json'), JSON.stringify({
      endpoint: audience,
      ca: await readFile(join(this.directory, 'server.crt'), 'utf8'), enrollmentToken: enrollment.body.enrollmentToken
    }));
    this.volume = await this.docker.createVolume({ Name: `gaia-machine-routing-${this.attemptId}-state`, Labels: this.labels });
    const bootstrap = await this.docker.createContainer({
      Image: this.tag, User: 'root', Labels: this.labels,
      Cmd: ['node', '-e', "const f=require('fs');f.chownSync('/qualification-state',1000,1000);f.chmodSync('/qualification-state',0o700)"],
      HostConfig: {
        NetworkMode: 'none', CapDrop: ['ALL'], CapAdd: ['CHOWN', 'FOWNER'],
        Mounts: [{ Type: 'volume', Source: this.volume.name, Target: '/qualification-state' }]
      }
    });
    this.containers.push(bootstrap.id);
    await bootstrap.start();
    assert.equal((await bootstrap.wait()).StatusCode, 0);
    await bootstrap.remove();
    await this.startAgent();
    await this.wait(async () => {
      const machine = await this.knex('workspace_execution_machines').where({ computerId: this.computerId }).first('id');
      if (!machine) {
        return false;
      }
      this.machineId = machine.id as string;
      return this.router.isConnected(this.machineId);
    });
    await this.knex('workspace_computers').where({ id: this.computerId }).update({ status: 'ready' });
    await this.knex('workspace_runs').insert({
      id: this.workspaceId, userId: 'routing-owner', computerId: this.computerId,
      lifecycleLeaseOwner: this.lifecycleLease.owner, lifecycleLeaseExpiresAt: new Date(Date.now() + 240_000),
      status: 'starting', durable: true, generation: 1, runnerProvider: 'docker', runnerImage: `sha256:${'a'.repeat(64)}`
    });
  }

  operation(): MachineOperation {
    const request = {
      version: 1 as const, id: randomUUID(), kind: 'workspace.ensure' as const,
      binding: {
        machineId: this.machineId, userId: 'routing-owner', computerId: this.computerId,
        assignmentGeneration: 1, workspaceId: this.workspaceId, workspaceGeneration: 1
      },
      spec: { supervisorImage: `sha256:${'a'.repeat(64)}`, workloadImage: `sha256:${'b'.repeat(64)}`, gui: false, cpuMillis: 1000, memoryBytes: 536_870_912 }
    };
    return { ...request, requestDigest: operationDigest(request) };
  }

  authority(): WorkspaceConnectionAuthority {
    return {
      workspaceId: this.workspaceId, generation: 1,
      token: 'PRIVATE_ROUTED_RUN_ACCESS'.repeat(2), refreshToken: 'PRIVATE_ROUTED_RUN_REFRESH'.repeat(2),
      expiresAt: new Date(Date.now() + 60_000).toISOString(), httpUrl: 'https://callback.example', websocketUrl: 'wss://callback.example/runner'
    };
  }

  async deliver(operation: MachineOperation) {
    await this.wait(() => this.router.isConnected(this.machineId));
    return this.router.invoke<{ operationId: string; requestDigest: string; state: string }>({
      targetId: this.machineId,
      action: 'machine.operation', payload: { operationId: operation.id }, idempotencyKey: randomUUID(), timeoutMs: 10_000, replayOnReconnect: true
    });
  }

  async readState(path: string): Promise<unknown> {
    assert(this.agent);
    assert(/^[a-z0-9-]+\/[a-f0-9-]+\.(?:json|effect\.json)$/.test(path));
    return JSON.parse(await this.run('docker', ['exec', this.agent.id, 'node', '-e',
      "console.log(require('fs').readFileSync('/qualification-state/'+process.argv[1],'utf8'))", path]));
  }

  async restartAgent() {
    await this.stopAgent(true);
    await this.startAgent();
    await this.wait(() => this.router.isConnected(this.machineId));
  }

  async wait(condition: () => boolean | Promise<boolean>, timeout = 20_000): Promise<void> {
    const deadline = Date.now() + timeout;
    while (!await condition()) {
      assert(Date.now() < deadline, 'Machine routing condition timed out');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }

  async close(success: boolean): Promise<void> {
    const passed = await this.stopOwnedAgent(success);
    await this.closeControlPlane();
    if (passed && this.volume) await this.volume.remove();
    const receipt = {
      attemptId: this.attemptId, directory: this.directory, status: passed ? 'PASS' : 'FAILED: private SQL/state retained',
      machineId: this.machineId, containers: this.containers, stateVolume: this.volume?.name, encoded: this.encoded,
      terminalAt: new Date().toISOString(), limits: ['Real Linux fixture agent, WSS and independent SQLite service connections with local routing',
        'No workload Docker socket, VM provider, separate-process Redis or paid qualification']
    };
    await writeFile(join(this.directory, 'receipt.json'), JSON.stringify(receipt, null, 2));
    console.log(JSON.stringify({ kind: 'machine-operation-routing-receipt', ...receipt }));
    if (success && !passed) throw new Error('Machine routing shutdown qualification failed');
  }

  private async stopOwnedAgent(success: boolean): Promise<boolean> {
    try {
      if (this.agent) {
        await this.stopAgent(success);
      }
      return success;
    }
    catch (error) {
      await writeFile(join(this.directory, 'shutdown-failure.txt'), error instanceof Error ? error.message : 'Shutdown failed');
      if (this.agent) await this.agent.stop({ t: 5 }).catch(() => { }); // Preserve failed state; never count fallback as success.
      return false;
    }
  }

  private async closeControlPlane(): Promise<void> {
    await this.rootSockets?.adapter.disconnect();
    if (this.server) await new Promise<void>(resolve => this.server.close(() => resolve()));
    for (const container of [this.routingContainer, this.workerContainer]) if (container.isBound(RootTypes.SocketInvocationRouterRegistry)) {
      await container.get<SocketInvocationRouterRegistry>(RootTypes.SocketInvocationRouterRegistry).stop();
    }
    await this.workerKnex?.destroy();
    await this.knex?.destroy();
  }

  private connect() { return createKnex({ client: 'better-sqlite3', connection: { filename: join(this.directory, 'operations.sqlite') }, useNullAsDefault: true }); }

  private async operatorRequest(body: unknown, authenticated = true): Promise<{ status: number; body: Record<string, unknown> }> {
    const address = this.server.address();
    assert(address && typeof address !== 'string');
    const ca = await readFile(join(this.directory, 'server.crt'));
    return new Promise((resolve, reject) => {
      const request = httpsRequest({
        hostname: '127.0.0.1', port: address.port, path: '/api/v1/workspace-machines/enrollments',
        method: 'POST', ca, headers: { 'content-type': 'application/json', ...(authenticated ? { authorization: 'Bearer routing-operator-fixture' } : {}) }
      }, response => {
        let bytes = '';
        response.on('data', part => { bytes += part; });
        response.on('end', () => {
          resolve({ status: response.statusCode!, body: response.statusCode === 201 ? JSON.parse(bytes) : {} });
        });
      });
      request.on('error', reject);
      request.end(JSON.stringify(body));
    });
  }

  private async startAgent() {
    await writeFile(join(this.input, 'command.json'), JSON.stringify({ id: randomUUID(), action: 'noop' }));
    this.agent = await this.docker.createContainer({
      Image: this.tag, Labels: this.labels, Env: ['GAIA_MACHINE_AUTHORITY_FIXTURE=true'],
      HostConfig: {
        ReadonlyRootfs: true, CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges'], PidsLimit: 128,
        ...(process.platform === 'linux' ? { ExtraHosts: ['host.docker.internal:host-gateway'] } : {}),
        Mounts: [{ Type: 'volume', Source: this.volume.name, Target: '/qualification-state' },
        { Type: 'bind', Source: this.input, Target: '/qualification-input', ReadOnly: true }]
      }
    });
    this.containers.push(this.agent.id);
    await this.agent.start();
  }

  private async stopAgent(remove: boolean) {
    const agent = this.agent;
    if (!agent) return;
    await writeFile(join(this.input, 'command.json'), JSON.stringify({ id: randomUUID(), action: 'stop' }));
    let timer: ReturnType<typeof setTimeout>;
    const result = await Promise.race([agent.wait(), new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('Agent shutdown timed out')), 10_000); })]).finally(() => clearTimeout(timer));
    await writeFile(join(this.directory, `agent-${this.containers.length}.log`), await agent.logs({ stdout: true, stderr: true }));
    assert.equal(result.StatusCode, 0);
    if (remove) {
      await agent.remove();
    }
    this.agent = undefined;
  }

  private run(command: string, args: string[]): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { cwd: this.root, windowsHide: true });
      let log = '';
      child.stdout.on('data', chunk => { log += chunk; });
      child.stderr.on('data', chunk => { log += chunk; });
      child.once('error', reject);
      child.once('exit', code => {
        void (command === 'docker' && args[0] === 'build' ? writeFile(join(this.directory, 'image-build.log'), log) : Promise.resolve())
          .then(() => code === 0 ? resolve(log) : reject(new Error(`Machine qualification process failed: ${log.slice(-2000)}`)), reject);
      });
    });
  }
}
