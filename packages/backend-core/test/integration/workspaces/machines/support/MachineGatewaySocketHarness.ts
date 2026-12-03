import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import createKnex from 'knex';
import WebSocket from 'ws';
import { machineProof, MACHINE_MANAGEMENT_SUBPROTOCOL, parseMachineChannelServerFrame, type MachineChannelServerFrame } from '@gaia-framework/workspace-machine-protocol';
import { createMachineWebSocketFixture } from '../../../../support/machines/createMachineWebSocketFixture.js';
import { MachineAuthenticationService } from '../../../../../src/modules/workspaces/application/services/machines/MachineAuthenticationService.js';
import { MachineConnectionService } from '../../../../../src/modules/workspaces/application/services/machines/MachineConnectionService.js';
import { KnexMachineConnectionRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/connections/KnexMachineConnectionRepository.js';
import type { MachineCapacityRegistrationService } from '../../../../../src/modules/workspaces/application/services/machines/MachineCapacityRegistrationService.js';
import { MachineGateway, type MachineGatewayObserver } from '../../../../../src/modules/workspaces/infrastructure/api/machines/MachineGateway.js';
import { Ed25519MachineProofVerifier } from '../../../../../src/modules/workspaces/infrastructure/security/machines/Ed25519MachineProofVerifier.js';
import { KnexComputerRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import { KnexMachineIdentityRepository } from '../../../../../src/modules/workspaces/infrastructure/persistence/repositories/machines/KnexMachineIdentityRepository.js';
import { up as initial } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20260221025678_create_workspace_runs_table.js';
import { up as durable } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261019000100_add_durable_workspaces.js';
import { up as placement } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000100_add_workspace_execution_placement.js';
import { up as computers } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000200_add_computers.js';
import { up as machines } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000300_add_machine_identities.js';
import { up as operations } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000400_add_machine_workspace_operations.js';
import { up as capacityAuthority } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000100_add_machine_capacity_authority.js';
import { up as capacityReports } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261026000200_add_closed_machine_capacity_reports.js';
import { up as connections } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000500_add_machine_connections.js';
import { up as workspacePerformance } from '../../../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261124000200_workspace_performance.js';

export async function waitFor(condition: () => boolean, milliseconds = 3000): Promise<void> {
  const deadline = Date.now() + milliseconds;
  while (!condition()) {
    assert(Date.now() < deadline, 'Loopback socket condition timed out');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

export class MachineSocketPeer {
  readonly socket: WebSocket;
  private readonly frames: MachineChannelServerFrame[] = [];

  constructor(url: string, options: WebSocket.ClientOptions = {}) {
    this.socket = new WebSocket(url, MACHINE_MANAGEMENT_SUBPROTOCOL, options);
    this.socket.on('error', () => {});
    this.socket.on('message', data => this.frames.push(parseMachineChannelServerFrame(data.toString())));
  }

  get receivedKinds(): MachineChannelServerFrame['kind'][] { return this.frames.map(frame => frame.kind); }

  async next<K extends MachineChannelServerFrame['kind']>(kind: K): Promise<Extract<MachineChannelServerFrame, { kind: K }>> {
    await waitFor(() => this.frames.some(frame => frame.kind === kind));
    const index = this.frames.findIndex(frame => frame.kind === kind);
    return this.frames.splice(index, 1)[0] as Extract<MachineChannelServerFrame, { kind: K }>;
  }
}

/** Actual root upgrade listener and SQL/Ed25519 authority; loopback HTTP does not qualify TLS. */
export class MachineGatewaySocketHarness {
  readonly server = createServer();
  readonly machineId = randomUUID();
  readonly keys = generateKeyPairSync('ed25519');
  readonly publicKey = this.keys.publicKey.export({ format: 'jwk' }).x!;
  readonly peers: MachineSocketPeer[] = [];
  directory!: string;
  auth!: MachineAuthenticationService;
  connections!: MachineConnectionService;
  gateway!: MachineGateway;
  private sockets!: ReturnType<typeof createMachineWebSocketFixture>;
  private database!: ReturnType<typeof createKnex>;
  get endpoint(): string {
    const address = this.server.address();
    assert(address && typeof address !== 'string');
    return `ws://127.0.0.1:${address.port}`;
  }
  private audience!: string;
  private enrollmentToken!: string;
  private readonly otherApis: Array<{ server: ReturnType<typeof createServer>; database: ReturnType<typeof createKnex>;
    sockets: ReturnType<typeof createMachineWebSocketFixture> }> = [];

  get adapter() { return this.sockets.adapter; }

  get persistenceForAssertions() { return this.database; }

  get humanAuth() { return this.sockets.humanAuth; }

  get genericRoutes() { return this.sockets.genericRoutes; }

  async start(observer: MachineGatewayObserver = {}, enabled = true, credentialSeconds = 30,
    registrations?: Pick<MachineCapacityRegistrationService, 'pendingForConnection' | 'prepareForConnection'>): Promise<void> {
    this.directory = await mkdtemp(join(tmpdir(), 'gaia-machine-upgrade-'));
    this.database = createKnex({ client: 'better-sqlite3', connection: { filename: join(this.directory, 'authority.sqlite') }, useNullAsDefault: true });
    for (const migrate of [initial, durable, placement, computers, machines, operations, connections, workspacePerformance, capacityAuthority, capacityReports]) await migrate(this.database);
    this.server.listen(0, '127.0.0.1');
    await once(this.server, 'listening');
    const audience = `${this.endpoint.replace('ws:', 'wss:')}/workspace-machines/connect`;
    this.audience = audience;
    const repository = new KnexComputerRepository(this.database), now = new Date(), computerId = randomUUID();
    await repository.create({ id: computerId, userId: 'socket-owner', name: 'Socket fixture', status: 'stopped',
      placement: { profileId: 'socket-fixture', profileRevision: 'one', provider: 'docker' }, revision: 0,
      assignmentGeneration: 0, createdAt: now, updatedAt: now });
    this.auth = new MachineAuthenticationService(new KnexMachineIdentityRepository(this.database), repository,
      { async assertEnrollmentAllowed(computer) { assert.equal(computer.placement.profileId, 'socket-fixture'); } },
      new Ed25519MachineProofVerifier(), { audience, enrollmentSeconds: 60, credentialSeconds });
    this.enrollmentToken = (await this.auth.createEnrollment('socket-operator', 'socket-owner', computerId)).enrollmentToken;
    this.connections = new MachineConnectionService(new KnexMachineConnectionRepository(this.database));
    this.gateway = new MachineGateway(this.auth, audience, this.connections, observer, registrations);
    this.sockets = createMachineWebSocketFixture(this.server, enabled ? this.gateway : undefined);
    this.humanAuth.validateUserToken.resolves({ kind: 'user', userId: 'socket-owner' });
  }

  open(path = '/workspace-machines/connect', options: WebSocket.ClientOptions = {}, endpoint = this.endpoint): MachineSocketPeer {
    const peer = new MachineSocketPeer(`${endpoint}${path}`, options);
    this.peers.push(peer);
    return peer;
  }

  async authorize(enroll = false, endpoint = this.endpoint): Promise<{ peer: MachineSocketPeer; grant: Extract<MachineChannelServerFrame, { kind: 'machine.authorized' }> }> {
    const peer = this.open('/workspace-machines/connect', {}, endpoint), challenge = await peer.next('machine.challenge');
    const extra = enroll ? { enrollmentTokenHash: createHash('sha256').update(this.enrollmentToken).digest('hex') } : {};
    const signature = sign(null, machineProof({ purpose: enroll ? 'enroll' : 'authenticate', audience: challenge.serverAudience,
      nonce: challenge.nonce, machineId: this.machineId, publicKey: this.publicKey, ...extra }), this.keys.privateKey).toString('base64url');
    peer.socket.send(JSON.stringify({ version: 3, id: randomUUID(), kind: enroll ? 'machine.enroll' : 'machine.authenticate',
      machineId: this.machineId, publicKey: this.publicKey, nonce: challenge.nonce, signature,
      ...(enroll ? { enrollmentToken: this.enrollmentToken, architecture: 'linux/amd64', agentVersion: 'socket-fixture' } : {}) }));

    return { peer, grant: await peer.next('machine.authorized') };
  }

  async additionalApi(observer: MachineGatewayObserver = {}) {
    const database = createKnex({ client: 'better-sqlite3', connection: { filename: join(this.directory, 'authority.sqlite') }, useNullAsDefault: true });
    const auth = new MachineAuthenticationService(new KnexMachineIdentityRepository(database), new KnexComputerRepository(database),
      { async assertEnrollmentAllowed() { throw new Error('Enrollment uses the first API'); } }, new Ed25519MachineProofVerifier(),
      { audience: this.audience, enrollmentSeconds: 60, credentialSeconds: 30 });
    const server = createServer(), gateway = new MachineGateway(auth, this.audience,
      new MachineConnectionService(new KnexMachineConnectionRepository(database)), observer);
    const sockets = createMachineWebSocketFixture(server, gateway);
    this.otherApis.push({ server, database, sockets });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert(address && typeof address !== 'string');

    return { authorize: () => this.authorize(false, `ws://127.0.0.1:${address.port}`) };
  }

  async close(passed: boolean): Promise<void> {
    for (const peer of this.peers) peer.socket.terminate();
    for (const api of this.otherApis) {
      await api.sockets.adapter.disconnect();
      await new Promise<void>((resolve, reject) => api.server.close(error => error ? reject(error) : resolve()));
      await api.database.destroy();
    }
    await this.sockets?.adapter.disconnect();
    await this.gateway?.close();
    if (this.server.listening) await new Promise<void>((resolve, reject) => this.server.close(error => error ? reject(error) : resolve()));
    await this.database?.destroy();
    if (!this.directory) return;
    const receipt = this.terminalReceipt(passed);
    await writeFile(join(this.directory, 'receipt.json'), JSON.stringify(receipt, null, 2));
    console.log(JSON.stringify({ kind: 'machine-root-upgrade-receipt', directory: this.directory, ...receipt }));
  }

  private terminalReceipt(passed: boolean) {
    return { status: passed ? 'PASS' : 'FAILED', terminalAt: new Date().toISOString(),
      machineId: this.machineId, genericRoutes: this.sockets?.genericRoutes ?? [],
      limits: ['Root upgrade/SQL/Ed25519 loopback transport only; no TLS, Docker, VM or full Run qualification'] };
  }
}
