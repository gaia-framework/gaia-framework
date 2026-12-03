
import { createHash, randomInt, randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import {
  MACHINE_MANAGEMENT_SUBPROTOCOL, MAX_MACHINE_FRAME_BYTES, parseMachineChannelServerFrame,
  MachineChannelAgentFrameSchema, sameMachineChannelConnection, pendingMachineCapacityReceipt,
  type ActiveCapacityServerFrame, type ActiveCapacityAgentFrame, type MachineChannelServerFrame,
  type MachineChannelAgentFrame, type PendingMachineCapacityHandoff, type PendingMachineCapacityReceipt,
  type MachineCapacityReport, type MachineAssignment, type MachineOperation, type WorkspaceConnectionAuthority,
} from '@gaia-framework/workspace-machine-protocol';
import { MachineIdentity } from '../identity/MachineIdentity.js';
import type { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';
export type ActiveCapacityResponse<T = Exclude<ActiveCapacityAgentFrame, { kind: 'capacity.activate-request' }>> = T extends ActiveCapacityAgentFrame
  ? Omit<T, 'version' | 'id' | 'credential' | 'assignment'> : never;
export interface ActiveCapacityPhysicalSession {
  readonly connection: { machineId: string; connectionId: string; generation: number };
  readonly assignment: MachineAssignment; readonly credentialEpoch: number;
  readonly receipt: { wall: number; monotonic: number };
}
export interface MachineActiveCapacityTransport {
  accept(frame: ActiveCapacityServerFrame, physical: ActiveCapacityPhysicalSession, assertCurrent: () => void,
    respond: (frame: ActiveCapacityResponse) => Promise<void>, assertAccepted?: () => void): Promise<void>;
  freeze?(physical: Pick<ActiveCapacityPhysicalSession, 'connection' | 'assignment' | 'credentialEpoch'>): void;
  hasExpiredUnpublishedActivation?(physical: Pick<ActiveCapacityPhysicalSession, 'connection' | 'assignment' | 'credentialEpoch'>, frozenAt?: number): boolean;
  hasUnpublishedPhaseWrite?(physical: Pick<ActiveCapacityPhysicalSession, 'connection' | 'assignment' | 'credentialEpoch'>): boolean;
  seal(physical: Pick<ActiveCapacityPhysicalSession, 'connection' | 'assignment' | 'credentialEpoch'>): Promise<void> | void;
  drain(): Promise<void>;
}


type Authorized = Extract<MachineChannelServerFrame, { kind: 'machine.authorized' }>;
type Challenge = Extract<MachineChannelServerFrame, { kind: 'machine.challenge' }>;
type ProofEnvelope = Pick<Extract<MachineChannelAgentFrame, { kind: 'machine.authenticate' }>, 'version' | 'id' | 'machineId' | 'publicKey' | 'nonce'>;
type Observation = Pick<Extract<MachineChannelAgentFrame, { kind: 'operation.observed' }>, 'state' | 'code'>;
export interface MachineConnectionOptions {
  endpoint: string;
  ca?: string;
  state: ProtectedStateDirectory;
  identity: MachineIdentity;
  enrollmentToken?: () => Promise<string | undefined>;
  workspacePerformance?: (assignment: MachineAssignment) => import('@gaia-framework/workspace-machine-protocol').WorkspacePerformanceSample[];
  capacity: () => Promise<{ availableCpuMillis: number; availableMemoryBytes: number; storageReady: boolean }>;
  closedCapacityReport?: (assignment: MachineAssignment) => Promise<MachineCapacityReport | undefined>;
  pendingCapacityPolicyHandoff?: true;
  installPendingCapacity?: (handoff: PendingMachineCapacityHandoff, assignment: MachineAssignment, assertCurrent: () => void) => Promise<PendingMachineCapacityReceipt>;
  operation: (operation: MachineOperation, assignment: MachineAssignment, authority?: WorkspaceConnectionAuthority) => Promise<Observation>;
  onState?: (state: 'connecting' | 'authorized' | 'disconnected' | 'unauthorized' | 'revoked' | 'activation_expired' | 'recovery_required') => void;
  onAuthorized?: () => Promise<void>;
  reconnectMinMs?: number;
  reconnectMaxMs?: number;
}

/** Outbound authenticated management; this class has no Docker/socket forwarding API. */
export class MachineConnection {
  #identity: MachineIdentity;
  #grant?: Authorized;
  private socket?: WebSocket;
  private closingSocket?: WebSocket;
  private generation = 0;
  private stopped = true;
  private mode: 'authenticate' | 'enroll' | 'rotate' | 'pending-auth' = 'authenticate';
  private rotationSent = false;
  private retry?: ReturnType<typeof setTimeout>;
  private refresh?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private attempts = 0;
  private enrolled = false;
  private pendingPolicyObserved = false;
  private proofIdentity?: MachineIdentity;
  private challengeConnectionId?: string;
  private phase: 'waiting-challenge' | 'waiting-grant' | 'authorized' = 'waiting-challenge';
  private readonly pendingIo = new Set<Promise<unknown>>();
  private draining?: Promise<void>;

  constructor(private readonly options: MachineConnectionOptions) {
    if (process.platform !== 'linux' || !['x64', 'arm64'].includes(process.arch)) throw new Error('Installed machine connections require supported Linux architecture');
    const url = new URL(options.endpoint);
    if (url.protocol !== 'wss:' || url.username || url.password || url.search || url.hash) throw new Error('Machine management requires an authenticated WSS endpoint');
    this.#identity = options.identity;
  }

  async start(): Promise<void> {
    if (this.draining) throw new Error('Machine connection is draining');
    if (!this.stopped) return;
    this.stopped = false;
    await this.track(this.initialize(++this.generation));
  }

  private async initialize(generation: number): Promise<void> {
    const saved = await this.options.state.read('identity', 'assignment.json');
    if (this.stopped || this.generation !== generation) return;
    this.enrolled = Boolean(saved);
    const pending = await this.#identity.pendingRotation();
    if (this.stopped || this.generation !== generation) return;
    this.mode = pending ? 'pending-auth' : 'authenticate';
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.generation++;
    clearTimeout(this.retry);
    this.clearSession();
    this.socket?.terminate();
    this.socket = undefined;
  }

  /** Release installation ownership only after accepted management I/O has settled. */
  async stopAndDrain(): Promise<void> {
    this.stop();
    this.draining ??= this.drain();
    try { await this.draining; }
    finally {
      this.clearSession();
      this.draining = undefined;
    }
  }

  private async drain(): Promise<void> {
    while (this.pendingIo.size) await Promise.allSettled(this.pendingIo);
  }

  async requestKeyRotation(): Promise<void> {
    const socket = this.socket;
    const grant = this.#grant;
    if (!socket || !grant || !this.currentGrant(socket, grant)) throw new Error('Machine is not authorized');
    await this.track(this.rotate(socket, grant));
  }

  private async rotate(socket: WebSocket, grant: Authorized): Promise<void> {
    await this.#identity.prepareRotation();
    if (!this.currentGrant(socket, grant)) return;
    this.mode = 'rotate';
    this.restart();
  }

  private connect(): void {
    if (this.stopped) return;
    this.options.onState?.('connecting');
    if (this.stopped) return;
    // A sent rotation may have changed server authority even when its grant was
    // lost. Authenticate the prepared key before considering an old-key retry.
    if (this.mode === 'rotate' && this.rotationSent) this.mode = 'pending-auth';
    this.rotationSent = false;
    this.phase = 'waiting-challenge';
    this.proofIdentity = undefined;
    const socket = this.createSocket();
    this.socket = socket;
    this.closingSocket = undefined;
    let processing = Promise.resolve();
    socket.on('error', () => {});
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.closingSocket = socket;
      this.clearSession();
      this.options.onState?.('disconnected');
      if (!this.stopped) this.scheduleReconnect();
    });
    socket.on('message', (data, binary) => {
      if (!this.current(socket)) return;
      if (binary) {
        this.closeSocket(socket, 1008, 'Invalid management frame');
        return;
      }
      processing = this.queueMessage(socket, data.toString(), processing);
    });
  }

  private createSocket(): WebSocket {
    return new WebSocket(this.options.endpoint, MACHINE_MANAGEMENT_SUBPROTOCOL, { ca: this.options.ca, rejectUnauthorized: true,
      headers: this.options.workspacePerformance ? { 'X-Gaia-Workspace-Performance': '1' } : {},
      handshakeTimeout: 10_000, maxPayload: MAX_MACHINE_FRAME_BYTES, perMessageDeflate: false });
  }

  private queueMessage(socket: WebSocket, text: string, processing: Promise<void>): Promise<void> {
    return this.track(processing.then(() => this.receive(socket, text))
      .catch(() => { if (this.current(socket)) this.closeSocket(socket, 1008, 'Management validation failed'); }));
  }

  private async receive(socket: WebSocket, text: string): Promise<void> {
    if (!this.current(socket)) return;
    if (socket.protocol !== MACHINE_MANAGEMENT_SUBPROTOCOL) throw new Error('Current management channel required');
    await this.message(parseMachineChannelServerFrame(text), socket);
  }

  private async message(message: MachineChannelServerFrame, socket: WebSocket): Promise<void> {
    if (message.kind === 'machine.capacity-policy.pending') {
      await this.installPendingPolicy(message, socket);
      return;
    }
    if (message.kind === 'machine.challenge') {
      if (this.phase !== 'waiting-challenge') throw new Error('Unexpected machine challenge');
      this.challengeConnectionId = message.connectionId;
      this.phase = 'waiting-grant';
      await this.prove(message, socket);
      return;
    }
    if (message.kind === 'machine.authorized') {
      if (this.phase !== 'waiting-grant') throw new Error('Unexpected machine grant');
      await this.authorized(message, socket);
      return;
    }
    if (message.kind === 'machine.rejected') {
      this.rejected(message.code);
      return;
    }
    if (message.kind !== 'operation.dispatch') throw new Error('Unsupported management frame for this role');
    await this.observeOperation(message, socket);
  }

  private async installPendingPolicy(message: Extract<MachineChannelServerFrame, { kind: 'machine.capacity-policy.pending' }>, socket: WebSocket): Promise<void> {
    if (this.options.pendingCapacityPolicyHandoff !== true) throw new Error('Pending policy handoff was not enabled by protected configuration');
    const grant = this.#grant;
    if (!grant || !sameMachineChannelConnection(grant.connection, message.connection) || this.phase !== 'authorized' || message.credentialEpoch !== grant.credentialEpoch) throw new Error('Machine pending policy authority changed');
    this.assertAssignment(grant.assignment, message.handoff.policy.assignment);
    const assertCurrent = () => {
      if (!this.current(socket) || this.#grant !== grant || this.phase !== 'authorized'
        || Date.parse(grant.expiresAt) <= Date.now()) throw new Error('Machine pending policy session changed');
    };
    assertCurrent();
    this.pendingPolicyObserved = true;
    let receipt: PendingMachineCapacityReceipt;
    try {
      if (!this.options.installPendingCapacity) throw new Error('Pending policy installation is unavailable');
      receipt = await this.options.installPendingCapacity(message.handoff, grant.assignment, assertCurrent);
    } catch {
      this.reportUnavailable(socket, grant);
      return;
    } // No ack; management reconciliation remains available.
    assertCurrent();
    if (JSON.stringify(receipt) !== JSON.stringify(pendingMachineCapacityReceipt(message.handoff))) throw new Error('Pending policy receipt differs');
    this.send({ version: 3, id: randomUUID(), kind: 'machine.capacity-policy.installed', requestId: message.id,
      assignment: grant.assignment, connection: grant.connection, credentialEpoch: grant.credentialEpoch, credential: grant.credential, receipt });
  }

  private async observeOperation(message: Extract<MachineChannelServerFrame, { kind: 'operation.dispatch' }>, socket: WebSocket): Promise<void> {
    const grant = this.#grant;
    if (this.phase !== 'authorized' || !grant || message.commitId !== null || !sameMachineChannelConnection(grant.connection, message.connection) || message.credentialEpoch !== grant.credentialEpoch
      || !this.currentGrant(socket, grant)) {
      throw new Error('Machine credential authority changed');
    }

    this.assertAssignment(grant.assignment, message.operation.binding);
    const observation = this.pendingPolicyObserved && message.operation.kind === 'workspace.ensure'
      ? { state: 'rejected' as const, code: 'capacity_unavailable' as const }
      : await this.options.operation(message.operation, grant.assignment, message.authority);
    // An accepted operation keeps its journal result if its original grant expires.
    if (!this.currentGrant(socket, grant)) return;

    this.send({ version: 3, id: randomUUID(), kind: 'operation.observed', assignment: grant.assignment,
      connection: grant.connection, credentialEpoch: grant.credentialEpoch, credential: grant.credential, operationId: message.operation.id, requestDigest: message.operation.requestDigest, ...observation });
  }

  private async prove(challenge: Challenge, socket: WebSocket): Promise<void> {
    this.proofIdentity = this.#identity;
    if (this.mode === 'pending-auth') {
      const pending = await this.#identity.pendingRotation();
      if (!this.current(socket)) return;
      this.proofIdentity = pending;
      if (!this.proofIdentity) {
        this.mode = 'authenticate';
        this.proofIdentity = this.#identity;
      }
    }
    const identity = this.proofIdentity!;
    const common = { version: 3 as const, id: randomUUID(), machineId: identity.machineId, publicKey: identity.publicKey, nonce: challenge.nonce };
    if (this.mode === 'rotate') {
      await this.proveRotation(challenge, socket, identity, common);
    } else if (this.mode === 'enroll') {
      await this.proveEnrollment(challenge, socket, identity, common);
    } else this.send({ ...common, kind: 'machine.authenticate', signature: identity.proof(challenge, this.options.endpoint, 'authenticate') });
  }

  private async proveRotation(challenge: Challenge, socket: WebSocket, identity: MachineIdentity, common: ProofEnvelope): Promise<void> {
    const proofs = await identity.rotationProofs(challenge, this.options.endpoint);
    if (!this.current(socket)) return;
    this.proofIdentity = proofs.replacement;
    this.send({ ...common, kind: 'machine.rotate', signature: proofs.signature,
      newPublicKey: proofs.replacement.publicKey, newSignature: proofs.newSignature });
    this.rotationSent = true;
  }

  private async proveEnrollment(challenge: Challenge, socket: WebSocket, identity: MachineIdentity, common: ProofEnvelope): Promise<void> {
    const token = await this.options.enrollmentToken?.();
    if (!this.current(socket)) return;
    if (!token) {
      this.stopped = true;
      this.options.onState?.('unauthorized');
      this.socket?.close(1008, 'Enrollment required');
      return;
    }
    this.send({ ...common, kind: 'machine.enroll', enrollmentToken: token,
      signature: identity.proof(challenge, this.options.endpoint, 'enroll', { enrollmentTokenHash: createHash('sha256').update(token).digest('hex') }),
      architecture: process.arch === 'arm64' ? 'linux/arm64' : 'linux/amd64', agentVersion: '0.1.0' });
  }

  private async authorized(grant: Authorized, socket: WebSocket): Promise<void> {
    const identity = this.authorizationIdentity(grant);
    if (!await this.persistAuthorization(grant, socket, identity) || !this.acceptsGrant(socket, grant)) return;
    await this.options.onAuthorized?.();
    if (!this.acceptsGrant(socket, grant)) return;
    this.#grant = grant;
    this.enrolled = true;
    this.mode = 'authenticate';
    this.rotationSent = false;
    this.phase = 'authorized';
    this.attempts = 0;
    this.options.onState?.('authorized');
    const ttl = Date.parse(grant.expiresAt) - Date.now();
    if (!this.current(socket)) return;
    this.refresh = setTimeout(() => { if (this.current(socket)) this.restart(); }, Math.max(25, ttl - Math.min(60_000, ttl / 4)));
    let reporting = false;
    const report = async () => {
      if (reporting) return;
      reporting = true;
      try {
        await this.reportCapacity(socket);
      } finally {
        reporting = false;
      }
    };

    this.heartbeat = setInterval(() => {
      void this.track(report()).catch(() => { if (this.current(socket)) this.restart(); });
    }, Math.max(50, Math.min(15_000, ttl / 2)));
    if (this.options.pendingCapacityPolicyHandoff === true) this.send({ version: 3, id: randomUUID(), kind: 'machine.capacity-policy.request',
      assignment: grant.assignment, credentialEpoch: grant.credentialEpoch, connection: grant.connection, credential: grant.credential });
    await report();
  }

  private authorizationIdentity(grant: Authorized): MachineIdentity {
    const identity = this.proofIdentity;
    if (!identity || grant.connection.connectionId !== this.challengeConnectionId || grant.assignment.machineId !== identity.machineId || Date.parse(grant.expiresAt) <= Date.now()) throw new Error('Machine grant is invalid');
    return identity;
  }

  private async persistAuthorization(grant: Authorized, socket: WebSocket, identity: MachineIdentity): Promise<boolean> {
    const saved = await this.options.state.read('identity', 'assignment.json');
    if (!this.acceptsGrant(socket, grant)) return false;
    if (saved) this.assertAssignment(JSON.parse(saved) as MachineAssignment, grant.assignment);
    await this.options.state.replace('identity', 'assignment.json', JSON.stringify(grant.assignment));
    if (!this.acceptsGrant(socket, grant)) return false;
    if (identity.publicKey !== this.#identity.publicKey) {
      await this.#identity.commitRotation(identity);
      // A completed durable key commit survives session closure. Future starts
      // must prove that committed identity even when this grant can no longer open.
      this.#identity = identity;
      if (!this.acceptsGrant(socket, grant)) return false;
    }

    return true;
  }

  private async reportCapacity(socket: WebSocket): Promise<void> {
    const grant = this.#grant;
    if (!grant || !this.canReportCapacity(socket, grant)) return;

    let report: MachineCapacityReport | undefined;
    try { report = await this.options.closedCapacityReport?.(grant.assignment); }
    catch {
      this.reportUnavailable(socket, grant);
      return;
    }
    if (!this.canReportCapacity(socket, grant)) return;

    if (report) {
      this.assertAssignment(grant.assignment, report.assignment);
      this.send({ version: 3, id: randomUUID(), kind: 'machine.capacity-report', assignment: grant.assignment, connection: grant.connection, credentialEpoch: grant.credentialEpoch, credential: grant.credential, report });
      return;
    }
    const capacity = await this.options.capacity();
    if (!this.canReportCapacity(socket, grant)) return;
    this.send({ version: 3, id: randomUUID(), kind: 'machine.heartbeat', assignment: grant.assignment,
      connection: grant.connection, credentialEpoch: grant.credentialEpoch, credential: grant.credential, ...capacity,
      ...(grant.workspacePerformance && capacity.storageReady && this.options.workspacePerformance ? { workspacePerformance: this.options.workspacePerformance(grant.assignment) } : {}) });
  }

  private canReportCapacity(socket: WebSocket, grant: Authorized): boolean {
    if (!this.currentGrant(socket, grant)) return false;
    if (!this.pendingPolicyObserved) return true;
    this.reportUnavailable(socket, grant);
    return false;
  }

  private currentGrant(socket: WebSocket, grant: Authorized): boolean {
    return this.current(socket) && this.#grant === grant && Date.parse(grant.expiresAt) > Date.now();
  }

  private reportUnavailable(socket: WebSocket, grant: Authorized): void {
    if (!this.currentGrant(socket, grant)) return;
    this.send({ version: 3, id: randomUUID(), kind: 'machine.heartbeat', assignment: grant.assignment,
      connection: grant.connection, credentialEpoch: grant.credentialEpoch, credential: grant.credential, availableCpuMillis: 0, availableMemoryBytes: 0, storageReady: false });
  }

  private rejected(code: Extract<MachineChannelServerFrame, { kind: 'machine.rejected' }>['code']): void {
    if (code === 'unavailable' || code === 'expired') {
      if (this.socket) { this.closeSocket(this.socket, 1000, 'Retry management connection'); }
      return;
    }
    if (code === 'revoked') {
      this.stopped = true;
      this.options.onState?.('revoked');
    }
    else if (code === 'unauthorized' && this.advanceRejectedMode()) { /* Retry only a previously prepared proof. */ }
    else {
      this.stopped = true;
      this.options.onState?.('unauthorized');
    }
    if (this.socket) this.closeSocket(this.socket, 1008, 'Machine authority rejected');
  }

  private advanceRejectedMode(): boolean {
    if (this.mode === 'pending-auth') {
      this.mode = 'rotate';
      return true;
    }
    if (this.mode === 'authenticate' && !this.enrolled && this.options.enrollmentToken) {
      this.mode = 'enroll';
      return true;
    }
    return false;
  }

  private restart(): void {
    this.clearSession();
    if (this.socket) this.closeSocket(this.socket, 1000, 'Renew management connection');
  }

  private scheduleReconnect(): void {
    clearTimeout(this.retry);
    const minimum = this.options.reconnectMinMs ?? 500, maximum = this.options.reconnectMaxMs ?? 30_000;
    const delay = Math.min(maximum, minimum * 2 ** Math.min(this.attempts++, 6));
    this.retry = setTimeout(() => this.connect(), delay + randomInt(Math.max(1, Math.ceil(delay / 4))));
  }

  private clearSession(): void {
    clearTimeout(this.refresh);
    clearInterval(this.heartbeat);
    this.#grant = undefined;
  }

  private current(socket: WebSocket): boolean { return !this.stopped && this.socket === socket && this.closingSocket !== socket; }

  private acceptsGrant(socket: WebSocket, grant: Authorized): boolean {
    if (!this.current(socket)) return false;
    if (Date.parse(grant.expiresAt) <= Date.now()) throw new Error('Machine grant expired during authorization');
    return true;
  }

  private closeSocket(socket: WebSocket, code: number, reason: string): void {
    this.closingSocket = socket;
    socket.close(code, reason);
  }

  private track<T>(pending: Promise<T>): Promise<T> {
    this.pendingIo.add(pending);
    void pending.then(() => this.pendingIo.delete(pending), () => this.pendingIo.delete(pending));
    return pending;
  }

  private send(message: MachineChannelAgentFrame): void {
    const validated = MachineChannelAgentFrameSchema.parse(message);
    if (this.socket?.readyState !== WebSocket.OPEN) throw new Error('Machine connection is unavailable');
    this.socket.send(JSON.stringify(validated));
  }

  private assertAssignment(one: MachineAssignment, two: MachineAssignment): void {
    if (one.machineId !== two.machineId || one.computerId !== two.computerId || one.userId !== two.userId
      || one.assignmentGeneration !== two.assignmentGeneration) throw new Error('Machine assignment changed');
  }
}

/** Lifecycle surface shared by ordinary GUI and initial native physical owners. */
export type MachineManagementConnection = Pick<MachineConnection, 'start' | 'stop' | 'stopAndDrain' | 'requestKeyRotation'>;
