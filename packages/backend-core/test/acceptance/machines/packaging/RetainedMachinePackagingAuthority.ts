import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:https';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import createKnex, { type Knex } from 'knex';
import { Container } from 'inversify';
import { createConfigService } from '../../../../src/config/config.js';
import CoreTypes from '../../../../src/core/infrastructure/di/types.js';
import { ToolInvocationCoordinator } from '../../../../src/core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import { registerSocketInvocationRouters } from '../../../../src/infrastructure/di/registerSocketInvocationRouters.js';
import { registerWorkspaceMachineManagement } from '../../../../src/infrastructure/di/registerWorkspaceMachineManagement.js';
import { RootTypes } from '../../../../src/infrastructure/di/types.js';
import type { SocketInvocationRouterRegistry } from '../../../../src/infrastructure/routing/SocketInvocationRouterRegistry.js';
import { SharedTypes } from '../../../../src/shared/di/types.js';
import type { WebSocketUpgradeEndpoint } from '../../../../src/shared/interfaces/WebSocketUpgradeEndpoint.js';
import type { WorkspaceExecutionPlacement } from '../../../../src/shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import { WorkspaceTypes } from '../../../../src/modules/workspaces/infrastructure/di/types.js';
import { KnexComputerRepository } from '../../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import { createWorkspaceExecutionProfiles } from '../../../../src/modules/workspaces/infrastructure/providers/WorkspaceExecutionProfileConfig.js';
import { up as initial } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20260221025678_create_workspace_runs_table.js';
import { up as durable } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261019000100_add_durable_workspaces.js';
import { up as placement } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000100_add_workspace_execution_placement.js';
import { up as computers } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000200_add_computers.js';
import { up as machines } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000300_add_machine_identities.js';
import { up as operations } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000400_add_machine_workspace_operations.js';
import { up as connections } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000500_add_machine_connections.js';
import { up as workspacePerformance } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261124000200_workspace_performance.js';
import { up as architecture } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261024000100_bind_machine_enrollment_architecture.js';
import { up as leases } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261024000200_fence_machine_operations_by_workspace_lease.js';
import { up as closedCapacity } from '../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000100_add_machine_capacity_authority.js';
import { createMachineWebSocketFixture } from '../../../support/machines/createMachineWebSocketFixture.js';

export interface PackagingAuthorityInput {
  kind: 'configure'; retainedSql: string; directory: string; host: string;
  certificate: string; privateKey: string; image: string; machineId: string;
}

/** Reconstitute public retained bindings only, never a full control-plane backup or Run fixture. */
export class RetainedMachinePackagingAuthority {
  private readonly container = new Container();
  private readonly database: Knex;
  private server?: Server;
  private sockets?: ReturnType<typeof createMachineWebSocketFixture>;
  private machineId = '';

  constructor(private readonly input: PackagingAuthorityInput) {
    this.database = createKnex({ client: 'better-sqlite3', connection: { filename: join(input.directory, 'authority.sqlite') }, useNullAsDefault: true });
  }

  async start(): Promise<string> {
    for (const migrate of [initial, durable, placement, computers, machines, operations, connections, workspacePerformance, architecture, leases, closedCapacity]) await migrate(this.database);
    const rows = JSON.parse(await readFile(this.input.retainedSql, 'utf8')) as Record<string, Array<Record<string, unknown>>>;
    const machine = rows.workspace_execution_machines.find(row => row.id === this.input.machineId);
    assert(machine?.status === 'enrolled' && machine.revokedAt === null && Number(machine.credentialEpoch) >= 2);
    const computer = rows.workspace_computers.find(row => row.id === machine.computerId && row.userId === machine.userId);
    assert(computer && computer.status !== 'deleted');
    assert(rows.workspace_runs.filter(row => row.computerId === computer.id).every(row => row.status === 'deleted'));
    this.machineId = String(machine.id);
    await this.database('workspace_computers').insert({ ...computer,
      placement: typeof computer.placement === 'string' ? computer.placement : JSON.stringify(computer.placement) });
    await this.database('workspace_execution_machines').insert(machine);
    await writeFile(join(this.input.directory, 'imported-public-bindings.json'), JSON.stringify({ machine, computer }, null, 2), { mode: 0o600 });
    this.server = createServer({ cert: this.input.certificate, key: this.input.privateKey }, (_request, response) => response.writeHead(404).end());
    this.server.listen(0, '0.0.0.0');
    await once(this.server, 'listening');
    const address = this.server.address();
    assert(address && typeof address !== 'string');
    const audience = `wss://${this.input.host}:${address.port}/workspace-machines/connect`;
    this.compose(audience, computer);
    this.sockets = createMachineWebSocketFixture(this.server, this.container.get<WebSocketUpgradeEndpoint>(SharedTypes.MachineWebSocketUpgradeEndpoint));

    return audience;
  }

  async snapshot() {
    const machine = await this.database('workspace_execution_machines').where({ id: this.machineId }).first('id', 'computerId', 'userId', 'publicKey', 'credentialEpoch', 'assignmentGeneration', 'status');
    const sessions = await this.database('workspace_machine_connections').where({ machineId: this.machineId }).orderBy('generation');
    const head = await this.database('workspace_machine_connection_heads').where({ machineId: this.machineId }).first();
    const credentialCount = await this.database('workspace_machine_credentials').where({ machineId: this.machineId }).count<{ count: number }>('* as count').first();
    return { machine, sessions, head, credentialCount: Number(credentialCount?.count ?? 0), observedAt: new Date().toISOString() };
  }

  async close(): Promise<void> {
    try {
      await this.sockets?.adapter.disconnect();
      if (this.server) await new Promise<void>(resolve => this.server!.close(() => resolve()));
      if (this.container.isBound(RootTypes.SocketInvocationRouterRegistry)) await this.container.get<SocketInvocationRouterRegistry>(RootTypes.SocketInvocationRouterRegistry).stop();
      await writeFile(join(this.input.directory, 'terminal-snapshot.json'), JSON.stringify(await this.snapshot(), null, 2), { mode: 0o600 });
    } finally { await this.database.destroy(); }
  }

  private compose(audience: string, computer: Record<string, unknown>): void {
    const config = createConfigService({ nodeEnv: 'test', runtime: { routing: { provider: 'local' } },
      'workspace-machines': { enabled: true, audience, authorityKey: randomBytes(32).toString('base64'), credentialSeconds: 4 },
      'workspace-execution': { defaultProfile: 'native-vm', profiles: { 'native-vm': { provider: 'docker', machine: {
        architecture: 'linux/amd64', supervisorImage: this.input.image, workloadImage: this.input.image, cpuMillis: 1000, memoryBytes: 536_870_912,
      } } } } });
    const profiles = createWorkspaceExecutionProfiles(config);
    const saved = typeof computer.placement === 'string' ? JSON.parse(computer.placement) as WorkspaceExecutionPlacement : computer.placement as WorkspaceExecutionPlacement;
    profiles.resolvePlacement(saved); // Refuse changing the retained placement revision to fit a test.
    this.container.bind(SharedTypes.KnexClient).toConstantValue(this.database);
    this.container.bind(WorkspaceTypes.ComputerRepository).toConstantValue(new KnexComputerRepository(this.database));
    this.container.bind(WorkspaceTypes.WorkspaceExecutionProfiles).toConstantValue(profiles);
    this.container.bind(CoreTypes.ToolInvocationCoordinator).toConstantValue(new ToolInvocationCoordinator());
    registerSocketInvocationRouters(this.container, config);
    registerWorkspaceMachineManagement(this.container, config, true);
  }
}
