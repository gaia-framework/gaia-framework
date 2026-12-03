import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  MACHINE_MANAGEMENT_SUBPROTOCOL, sameMachineChannelConnection, MACHINE_NATIVE_SUBPROTOCOL, parseMachineChannelAgentFrame, parseMachineChannelServerFrame,
  ActiveCapacityOperationSchema, parseActiveCapacityAgentFrame, encodeActiveCapacityServerFrame,
  activeCapacityValueDigest, PendingMachineCapacityHandoffSchema, type MachineChannelAgentFrame,
  type MachineChannelServerFrame, type ActiveCapacityOperation, type ActiveCapacityObservation,
  type ActiveCapacityServerFrame, MachineFrameError, MachineOperationSchema, MAX_MACHINE_FRAME_BYTES,
  operationDigest,
  pendingMachineCapacityReceipt,
  type PendingMachineCapacityHandoff, type PendingMachineCapacityInstalledFrame,
  type PendingMachineCapacityRequestFrame, type MachineCapacityReportFrame,
  type MachineOperation, type WorkspaceConnectionAuthority,
} from '@gaia-framework/workspace-machine-protocol';
import type { MachineRouteAddress, MachineRoutedConnectionAuthority } from '../../../../../shared/application/services/routing/MachineRoutedConnectionAuthority.js';
import type { SocketWrapper } from '../../../../../shared/types/SocketWrapper.js';
import type { MachineCapacityActivationService } from '../../../application/services/machines/MachineCapacityActivationService.js';
import type { MachineHandoverSlots } from './MachineHandoverSlots.js';
import type { MachineHandoverTransport } from './MachineHandoverTransport.js';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import WebSocket, { WebSocketServer, type RawData } from 'ws';
import type { MachineAuthenticationService } from '../../../application/services/machines/MachineAuthenticationService.js';
import type { ExecutionMachineIdentity, MachineChallenge, MachineCredentialGrant } from '../../../domain/models/machines/ExecutionMachineIdentity.js';
import { MachineAuthenticationError } from '../../../domain/errors/MachineAuthenticationError.js';
import type { WebSocketUpgradeEndpoint } from '../../../../../shared/interfaces/WebSocketUpgradeEndpoint.js';
import type { MachineConnectionService } from '../../../application/services/machines/MachineConnectionService.js';
import type { MachineDispatchAuthority, MachineConnectionFence } from '../../../domain/models/machines/MachineConnection.js';

import type { MachineCapacityRegistrationService } from '../../../application/services/machines/MachineCapacityRegistrationService.js';
import { PendingMachineCapacityUnavailableError } from '../../../domain/models/machines/MachineCapacityRegistration.js';

type Observation = Extract<MachineChannelAgentFrame, { kind: 'operation.observed' }>;
type Heartbeat = Extract<MachineChannelAgentFrame, { kind: 'machine.heartbeat' }>;
interface Session {
  performance?: boolean;
  nativeCapacity: boolean;
  route?: MachineRouteAddress;
  activeCapacityAttempted?: true;
  activeCapacityChallenge?: { activationId: string; heldSetRevision: string; deadlineUtc: string; refused: boolean; publicationEntered?: boolean };
  id: string;
  socket: WebSocket;
  challenge: MachineChallenge;
  grant?: MachineCredentialGrant;
  connection?: MachineConnectionFence;
  phase: 'challenge' | 'active' | 'closed';
  pendingPolicyRequested?: true;
  pendingPolicy?: { id: string; handoff: PendingMachineCapacityHandoff };
  installedPolicyDigest?: string;
  deadline: ReturnType<typeof setTimeout>;
}
export interface MachineGatewayObserver {
  routedSocket?(machineId: string, connectionId: string, userId: string): SocketWrapper;
  activeObservation?(machine: ExecutionMachineIdentity, observation: ActiveCapacityObservation, connection: MachineConnectionFence): Promise<void>;
  connected?(machine: ExecutionMachineIdentity, connectionId: string): Promise<void>;
  disconnected?(machine: ExecutionMachineIdentity, connectionId: string): Promise<void>;
  heartbeat?(machine: ExecutionMachineIdentity, heartbeat: Heartbeat): Promise<void>;
  observation?(machine: ExecutionMachineIdentity, observation: Observation, connection: MachineConnectionFence): Promise<void>;
}

export interface MachineInitialGatewayRuntime {
  readonly enabled: true;
  readonly slots: MachineHandoverSlots;
  readonly transport: MachineHandoverTransport;
  readonly routes: MachineRoutedConnectionAuthority;
  ready(): Promise<void>;
}

/** Management transport only. Resource decisions and persisted operation authority belong to application services. */
export class MachineGateway implements WebSocketUpgradeEndpoint {
  private readonly server = new WebSocketServer({
    noServer: true, maxPayload: MAX_MACHINE_FRAME_BYTES, perMessageDeflate: false,
    handleProtocols: protocols => {
      if (protocols.has(MACHINE_MANAGEMENT_SUBPROTOCOL)) return MACHINE_MANAGEMENT_SUBPROTOCOL;
      return protocols.has(MACHINE_NATIVE_SUBPROTOCOL) && this.initial ? MACHINE_NATIVE_SUBPROTOCOL : false;
    }
  });
  private readonly nativeSessions = new Map<string, Session>();
  private readonly sessions = new Map<string, Session>();
  private closing = false;
  private closingTask?: Promise<void>;
  private readonly processing = new Set<Promise<void>>();
  private connectionDrainFailed = false;

  constructor(private readonly auth: MachineAuthenticationService, private readonly audience: string,
    private readonly connections: MachineConnectionService,
    private readonly observer: MachineGatewayObserver = {},
    private readonly registrations?: Pick<MachineCapacityRegistrationService, 'pendingForConnection' | 'prepareForConnection'>
      & Partial<Pick<MachineCapacityRegistrationService, 'initialDispositionForConnection' | 'completeInitialDisposition'>>,
    private readonly initial?: MachineInitialGatewayRuntime, private readonly capacityActivations?: MachineCapacityActivationService) {
    if (initial && (!initial.enabled || !observer.routedSocket || !capacityActivations)) throw new Error('Initial native gateway composition is incomplete');
    this.server.on('connection', (socket, request) => {
      try { this.connected(socket, request?.headers['x-gaia-workspace-performance'] === '1'); } catch { socket.close(1008, 'Machine authority unavailable'); }
    });
    this.server.on('error', () => { });
  }

  tryUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    let url: URL;
    try { url = new URL(request.url ?? '/', this.audience); } catch { return false; }
    if (url.pathname !== new URL(this.audience).pathname) return false;
    this.upgrade(request, socket, head);
    return true;
  }

  upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    if (this.closing) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      return;
    }
    let url: URL;
    try { url = new URL(request.url ?? '/', this.audience); }
    catch {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return;
    }
    if (this.server.clients.size >= 512) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
      return;
    }
    if (url.pathname !== new URL(this.audience).pathname || url.search || request.headers.origin) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    const selected = request.headers['sec-websocket-protocol'];
    if (selected !== MACHINE_MANAGEMENT_SUBPROTOCOL && selected !== MACHINE_NATIVE_SUBPROTOCOL) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return;
    }
    if (selected === MACHINE_NATIVE_SUBPROTOCOL) {
      if (!this.initial) {
        socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');
        return;
      }
      this.track(this.initial.ready().then(() => {
        if (!socket.destroyed && !this.closing && this.server.clients.size < 512)
          this.server.handleUpgrade(request, socket, head, ws => this.server.emit('connection', ws, request));
        else socket.destroy();
      }, () => { if (!socket.destroyed) socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n'); }));
      return;
    }
    this.server.handleUpgrade(request, socket, head, ws => this.server.emit('connection', ws, request));
  }

  async dispatch(machineId: string, input: MachineOperation | ActiveCapacityOperation, authority?: WorkspaceConnectionAuthority, connectionId?: string, deadlineAt?: number): Promise<void> {
    if (input.version === 3) return this.dispatchActive(machineId, ActiveCapacityOperationSchema.parse(input), authority, connectionId, deadlineAt);
    const operation = MachineOperationSchema.parse(input);
    const session = this.sessions.get(machineId);
    if (!session?.grant || session.phase !== 'active') throw new Error('Machine is disconnected');
    if (connectionId && connectionId !== session.id) throw new MachineAuthenticationError();
    if (session.nativeCapacity) return this.dispatchInitial(session, operation, authority, deadlineAt);
    const machine = await this.assertConnected(machineId, session.id);
    if (this.sessions.get(machineId) !== session || session.phase !== 'active') throw new Error('Machine connection changed');
    this.assertBinding(machine, operation.binding);
    const { requestDigest, ...request } = operation;
    if (operationDigest(request) !== requestDigest) throw new Error('Machine operation digest mismatch');
    const dispatch = {
      version: 3 as const, id: randomUUID(), kind: 'operation.dispatch' as const, connection: session.connection!, commitId: null,
      credentialEpoch: machine.credentialEpoch, operation, ...(authority ? { authority } : {})
    };
    parseMachineChannelServerFrame(JSON.stringify(dispatch));
    this.send(session, dispatch);
  }

  async assertConnected(machineId: string, connectionId: string): Promise<ExecutionMachineIdentity> {
    const native = this.nativeSessions.get(connectionId);
    if (native) return this.assertConnectedInitial(native, machineId);
    const session = this.sessions.get(machineId);
    if (!session?.grant || session.id !== connectionId || session.phase !== 'active' || session.socket.readyState !== WebSocket.OPEN) {
      throw new MachineAuthenticationError();
    }
    const machine = await this.auth.authorizeCredential(machineId, session.grant.machine.credentialEpoch, session.grant.credential);
    if (!session.connection) throw new MachineAuthenticationError();
    await this.connections.assertCurrent(machine, session.connection);
    if (this.sessions.get(machineId) !== session || session.phase !== 'active') throw new MachineAuthenticationError();

    return machine;
  }

  async currentDispatchAuthority(machineId: string, connectionId: string): Promise<MachineDispatchAuthority> {
    const machine = await this.assertConnected(machineId, connectionId);
    const session = this.sessions.get(machineId);
    if (!session?.connection || session.id !== connectionId || session.phase !== 'active') throw new MachineAuthenticationError();
    return { machine, connection: { ...session.connection } };
  }

  disconnect(machineId: string, connectionId: string, code = 1008, reason = 'Machine route closed'): void {
    const session = this.sessions.get(machineId);
    if (session?.id === connectionId) session.socket.close(code, reason);
  }

  close(): Promise<void> {
    this.closing = true;
    this.closingTask ??= this.drain();
    return this.closingTask;
  }

  private async drain(): Promise<void> {
    for (const session of this.sessions.values()) {
      clearTimeout(session.deadline);
      session.socket.terminate();
    }
    for (const socket of this.server.clients) socket.terminate();
    await new Promise<void>(resolve => this.server.close(() => resolve()));
    while (this.processing.size) await Promise.allSettled(this.processing);
    if (this.connectionDrainFailed) throw new Error('Machine connection drain could not be persisted');
  }

  private track(pending: Promise<void>): void {
    this.processing.add(pending);
    void pending.then(() => this.processing.delete(pending), () => this.processing.delete(pending));
  }

  private connected(socket: WebSocket, performance: boolean): void {
    const challenge = { nonce: randomBytes(32).toString('hex'), audience: this.audience, expiresAt: new Date(Date.now() + 15_000) };
    const session: Session = { performance, nativeCapacity: socket.protocol === MACHINE_NATIVE_SUBPROTOCOL, id: randomUUID(), socket, challenge, phase: 'challenge', deadline: setTimeout(() => socket.close(1008, 'Authentication expired'), 15_000) };
    if (session.nativeCapacity) {
      if (!this.initial || !this.observer.routedSocket) throw new MachineAuthenticationError();
      this.nativeSessions.set(session.id, session);
      this.initial.slots.accept(session.id, {
        live: () => !this.isClosed(session), send: text => socket.send(text), close: () => socket.close(1008, 'Machine route retired'),
        routedSocket: (connection, userId) => this.observer.routedSocket!(connection.machineId, session.id, userId),
        authorized: connection => {
          const grant = session.grant;
          if (!grant) throw new MachineAuthenticationError();
          return {
            version: 3, id: randomUUID(), kind: 'machine.authorized', connection,
            assignment: assignment(grant.machine), credential: grant.credential,
            credentialEpoch: grant.machine.credentialEpoch, expiresAt: grant.expiresAt.toISOString()
          };
        }
      });
    }
    let messages = Promise.resolve();
    socket.on('error', () => { });
    socket.on('close', () => {
      session.phase = 'closed';
      clearTimeout(session.deadline);
      if (session.nativeCapacity && this.initial) {
        const route = session.route ?? this.initial.slots.descriptor(session.id)?.address;
        this.initial.slots.closing(session.id);
        this.nativeSessions.delete(session.id);
        if (route) this.track(this.initial.transport.release(route).then(() => {
          this.initial!.slots.assertClosedRoute(route);
          this.initial!.slots.releaseClosed(session.id);
          this.initial!.slots.forget(session.id);
        }).catch(() => { this.connectionDrainFailed = true; }));
        else this.initial.slots.forget(session.id);
      }

      const id = session.grant?.machine.id;
      if (session.connection) this.track(this.connections.disconnect(session.connection).catch(() => { this.connectionDrainFailed = true; }));
      if (id && this.sessions.get(id) === session) {
        this.sessions.delete(id);
        void this.observer.disconnected?.(session.grant!.machine, session.id).catch(() => { });
      }
    });
    socket.on('message', (data, binary) => {
      if (binary) {
        socket.close(1008, 'Invalid management frame');
        return;
      }
      messages = messages.then(() => session.nativeCapacity ? this.messageInitial(session, data) : this.message(session, data)).catch(error => this.reject(session, error));
      this.track(messages);
    });
    this.send(session, {
      version: 3, id: randomUUID(), kind: 'machine.challenge', connectionId: session.id,
      nonce: challenge.nonce, expiresAt: challenge.expiresAt.toISOString(), serverAudience: this.audience,
    });
  }

  private async messageInitial(session: Session, data: RawData): Promise<void> {
    if (this.isClosed(session)) return;
    const raw = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as Buffer);
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw);
    const discriminator: unknown = JSON.parse(text);
    if (discriminator && typeof discriminator === 'object' && (discriminator as { version?: unknown }).version === 4) {
      await this.activeCapacityMessage(session, text);
      return;
    }
    const frame = parseMachineChannelAgentFrame(text);
    if (session.phase === 'challenge') {
      await this.authenticateInitial(session, frame);
      return;
    }
    await this.observationInitial(session, frame);
  }

  private async authenticateInitial(session: Session, frame: MachineChannelAgentFrame): Promise<void> {
    const initial = this.initial;
    if (!initial || !session.nativeCapacity) throw new MachineAuthenticationError();
    let grant: MachineCredentialGrant;
    if (frame.kind === 'machine.enroll') grant = await this.auth.enroll(frame, session.challenge);
    else if (frame.kind === 'machine.authenticate') grant = await this.auth.authenticate(frame, session.challenge);
    else if (frame.kind === 'machine.rotate') grant = await this.auth.rotate(frame, session.challenge);
    else throw new MachineAuthenticationError();
    if (this.isClosed(session)) return;
    session.grant = grant;
    const fence = await this.connections.proposeNativeRoute(grant.machine, session.id);
    const prepared = await initial.transport.prepareSole(fence, grant.machine.userId);
    session.route = prepared.address;
    session.connection = fence;
    await this.connections.claimNativeRoute(grant.machine, fence, grant.expiresAt,
      createHash('sha256').update(grant.credential).digest('hex'), prepared.address);
    if (this.isClosed(session)) {
      await this.connections.disconnect(fence);
      return;
    }
    await this.assertConnectedInitial(session, grant.machine.id);
    const previous = this.sessions.get(grant.machine.id);
    if (previous && previous !== session) previous.socket.close(1008, 'Connection replaced');
    this.sessions.set(grant.machine.id, session);
    await this.offerPendingPolicy(session);
  }

  private async assertConnectedInitial(session: Session, machineId: string): Promise<ExecutionMachineIdentity> {
    if (!this.initial || !session.grant || !session.route || !session.connection || this.isClosed(session)
      || this.nativeSessions.get(session.id) !== session || session.grant.machine.id !== machineId) throw new MachineAuthenticationError();
    const machine = await this.auth.authorizeCredential(machineId, session.grant.machine.credentialEpoch, session.grant.credential);
    await this.connections.assertCurrent(machine, session.connection);
    await this.initial.transport.materialize(session.route);
    if (this.isClosed(session) || this.nativeSessions.get(session.id) !== session) throw new MachineAuthenticationError();
    if (session.phase !== 'active') {
      session.phase = 'active';
      clearTimeout(session.deadline);
      session.deadline = setTimeout(() => session.socket.close(1008, 'Credential expired'), Math.max(1, session.grant.expiresAt.getTime() - Date.now()));
    }

    return machine;
  }

  private async dispatchInitial(session: Session, operation: MachineOperation, authority: WorkspaceConnectionAuthority | undefined, deadlineAt?: number): Promise<void> {
    if (!session.grant || !session.route || deadlineAt === undefined || deadlineAt <= Date.now()) throw new MachineAuthenticationError();
    const machine = await this.assertConnectedInitial(session, session.grant.machine.id);
    this.assertCurrentSession(session);
    this.assertBinding(machine, operation.binding);
    this.initial!.slots.dispatch(session.route, {
      version: 3, id: randomUUID(), kind: 'operation.dispatch',
      credentialEpoch: machine.credentialEpoch, connection: session.connection!, commitId: null, operation, ...(authority ? { authority } : {})
    });
    if (deadlineAt <= Date.now()) throw new Error('outcome_unknown');
  }

  private async observationInitial(session: Session, frame: MachineChannelAgentFrame): Promise<void> {
    const grant = session.grant;
    if (!grant || !session.route || !session.connection || !('credential' in frame) || !('connection' in frame)
      || frame.credential !== grant.credential || frame.credentialEpoch !== grant.machine.credentialEpoch
      || JSON.stringify(frame.connection) !== JSON.stringify(session.connection)) throw new MachineAuthenticationError();
    const machine = await this.auth.authorizeCredential(grant.machine.id, grant.machine.credentialEpoch, frame.credential);
    this.assertBinding(machine, frame.assignment);
    await this.initial!.routes.assertCurrent(session.route, 'management');
    await this.connections.assertCurrent(machine, session.connection);
    this.assertCurrentSession(session);
    if (frame.kind === 'machine.native-initial-disposition.request') {
      if (!this.registrations?.initialDispositionForConnection) throw new MachineAuthenticationError();
      const disposition = await this.registrations.initialDispositionForConnection(machine, session.connection, frame.recoveryId);
      await this.connections.assertCurrent(machine, session.connection);
      this.assertCurrentSession(session);
      const response = {
        version: 3 as const, id: randomUUID(), kind: 'machine.native-initial-disposition' as const,
        requestId: frame.id, connection: session.connection, credentialEpoch: machine.credentialEpoch, disposition
      };
      parseMachineChannelServerFrame(JSON.stringify(response));
      this.send(session, response);
    } else if (frame.kind === 'machine.native-initial-disposition.complete') {
      if (!this.registrations?.completeInitialDisposition) throw new MachineAuthenticationError();
      const completion = await this.registrations.completeInitialDisposition(machine, session.connection,
        frame.recoveryId, frame.dispositionSha256, frame.completion);
      await this.connections.assertCurrent(machine, session.connection);
      this.assertCurrentSession(session);
      const response = {
        version: 3 as const, id: randomUUID(), kind: 'machine.native-initial-disposition.completed' as const,
        requestId: frame.id, connection: session.connection, credentialEpoch: machine.credentialEpoch,
        recoveryId: frame.recoveryId, dispositionSha256: frame.dispositionSha256, completion
      };
      parseMachineChannelServerFrame(JSON.stringify(response));
      this.send(session, response);
    } else if (frame.kind === 'machine.heartbeat') {
      await this.observe(session, machine, frame);
      await this.offerPendingPolicy(session);
    } else if (frame.kind === 'operation.observed') {
      await this.observe(session, machine, frame);
    } else if (frame.kind === 'machine.capacity-report') await this.connections.observeCapacityReport(machine, session.connection, frame.report);
    else if (frame.kind === 'machine.capacity-policy.request') {
      session.pendingPolicyRequested = true;
      await this.offerPendingPolicy(session);
    } else if (frame.kind === 'machine.capacity-policy.installed') {
      await this.pendingPolicyInstalled(session, frame);
    } else throw new MachineAuthenticationError();
  }

  private async activeCapacityMessage(session: Session, text: string): Promise<void> {
    this.assertCurrentSession(session);
    const service = this.capacityActivations, grant = session.grant, connection = session.connection;
    if (!service || !session.nativeCapacity || !grant || !connection) throw new MachineAuthenticationError();
    const frame = parseActiveCapacityAgentFrame(text);
    if (frame.credential !== grant.credential) throw new MachineAuthenticationError();
    const machine = await this.auth.authorizeCredential(grant.machine.id, grant.machine.credentialEpoch, frame.credential);
    this.assertCurrentSession(session);
    this.assertBinding(machine, frame.assignment);
    await this.connections.assertCurrent(machine, connection);
    this.assertCurrentSession(session);
    if (frame.kind === 'capacity.activate-request') {
      if (session.activeCapacityAttempted || session.installedPolicyDigest !== frame.policyDigest) throw new MachineAuthenticationError();
      session.activeCapacityAttempted = true;
      const packet = await service.beginActive(machine, connection);
      this.assertCurrentSession(session);
      if (packet.header.policyDigest !== frame.policyDigest) throw new MachineAuthenticationError();
      session.activeCapacityChallenge = {
        activationId: packet.header.activationId, heldSetRevision: packet.header.heldSetRevision,
        deadlineUtc: packet.header.current.deadlineUtc, refused: false
      };
      await this.sendActiveCapacity(session, {
        version: 4, id: randomUUID(), kind: 'capacity.activate-begin',
        credentialEpoch: machine.credentialEpoch, header: packet.header
      });
      for (const page of packet.pages) {
        this.assertCurrentSession(session);
        if (Date.parse(packet.header.current.deadlineUtc) <= Date.now()) throw new MachineAuthenticationError('expired');
        await this.sendActiveCapacity(session, { version: 4, id: randomUUID(), kind: 'capacity.activate-page', credentialEpoch: machine.credentialEpoch, page });
      }
      await this.sendActiveCapacity(session, {
        version: 4, id: randomUUID(), kind: 'capacity.activate-end', credentialEpoch: machine.credentialEpoch,
        activationId: packet.header.activationId, heldSetRevision: packet.header.heldSetRevision
      });
      return;
    }
    const original = session.activeCapacityChallenge;
    if (frame.kind === 'capacity.active-observed') {
      if (!this.observer.activeObservation) throw new Error('Original active observation owner is unavailable');
      await this.observer.activeObservation(machine, frame.observation, connection);
      return;
    }
    if (!original || original.refused) throw new MachineAuthenticationError();
    if (frame.kind === 'capacity.activation-refused') {
      if (frame.activationId !== original.activationId) throw new MachineAuthenticationError();
      original.refused = true;
      return; // Durable SQL/native history and every charge remain retained.
    }
    if (frame.kind === 'capacity.native-ready') {
      if (frame.ready.activationId !== original.activationId || frame.ready.heldSetRevision !== original.heldSetRevision) throw new MachineAuthenticationError();
      const committed = await service.commitActive(machine, connection, frame.ready);
      this.assertCurrentSession(session);
      await this.sendActiveCapacity(session, {
        version: 4, id: randomUUID(), kind: 'capacity.activate-commit',
        credentialEpoch: machine.credentialEpoch, activation: committed
      });
      return;
    }
    if (frame.kind === 'capacity.native-active') {
      const staged = this.initial, route = session.route;
      if (!staged || !route) throw new MachineAuthenticationError();
      const preparation = staged.slots.prepared(session.id);
      const assertOriginal = () => {
        this.assertCurrentSession(session);
        if (session.grant !== grant || session.connection !== connection || session.activeCapacityChallenge !== original
          || frame.active.reference.activationId !== original.activationId || original.refused
          || Date.parse(original.deadlineUtc) <= Date.now() || this.initial !== staged || session.route !== route) throw new MachineAuthenticationError();
        const current = staged.slots.prepared(session.id);
        if (current.preparationId !== preparation.preparationId || JSON.stringify(current.address) !== JSON.stringify(route)) throw new MachineAuthenticationError();
      };
      const assertHead = async () => {
        assertOriginal();
        await staged.routes.assertCurrent(route, 'management');
        assertOriginal();
      };
      assertOriginal();
      // A lost reply/uncertain SQL result never permits another publication on this original attempt.
      if (original.publicationEntered) throw new MachineAuthenticationError();
      original.publicationEntered = true;
      await assertHead();
      const nativeActiveSha256 = activeCapacityValueDigest(frame.active);
      const published = await service.publishActive(machine, connection, frame.active);
      assertOriginal();
      await assertHead();
      if (activeCapacityValueDigest(published) !== activeCapacityValueDigest(frame.active.reference)) throw new MachineAuthenticationError();
      const current = await this.auth.authorizeCredential(machine.id, machine.credentialEpoch, frame.credential);
      assertOriginal();
      this.assertBinding(current, frame.assignment);
      await this.connections.assertCurrent(current, connection);
      assertOriginal();
      if (!this.registrations) throw new MachineAuthenticationError();
      const pending = await this.registrations.pendingForConnection(current, connection);
      assertOriginal();
      if (!pending || PendingMachineCapacityHandoffSchema.parse(pending).policyDigest !== frame.active.reference.policyDigest
        || session.installedPolicyDigest !== frame.active.reference.policyDigest) throw new MachineAuthenticationError();
      await assertHead();
      await this.sendActiveCapacity(session, {
        version: 4, id: randomUUID(), kind: 'capacity.activate-published',
        credentialEpoch: machine.credentialEpoch, reference: published, nativeActiveSha256
      });
      assertOriginal();
      return;
    }
    throw new MachineAuthenticationError();
  }

  private async dispatchActive(machineId: string, operation: ActiveCapacityOperation, authority: WorkspaceConnectionAuthority | undefined,
    connectionId: string | undefined, deadlineAt: number | undefined): Promise<void> {
    if (!connectionId) throw new MachineAuthenticationError();
    const session = this.nativeSessions.get(connectionId);
    if (!session?.nativeCapacity || session.grant?.machine.id !== machineId || !this.capacityActivations) throw new MachineAuthenticationError();
    const machine = await this.assertConnected(machineId, connectionId);
    this.assertCurrentSession(session);
    this.assertBinding(machine, operation.binding);
    if (deadlineAt === undefined || deadlineAt <= Date.now()) throw new Error('outcome_unknown');
    await this.sendActiveCapacity(session, {
      version: 4, id: randomUUID(), kind: 'capacity.operation-dispatch',
      credentialEpoch: machine.credentialEpoch, operation, ...(authority ? { authority } : {})
    });
    this.assertCurrentSession(session);
    if (deadlineAt <= Date.now()) throw new Error('outcome_unknown');
  }

  private async sendActiveCapacity(session: Session, frame: ActiveCapacityServerFrame): Promise<void> {
    this.assertCurrentSession(session);
    if (!session.nativeCapacity) throw new MachineAuthenticationError();
    const bytes = encodeActiveCapacityServerFrame(frame);
    const original = new Promise<void>((resolve, reject) => { session.socket.send(bytes, error => error ? reject(error) : resolve()); });
    this.track(original);
    await original;
    this.assertCurrentSession(session);
  }

  private async message(session: Session, data: RawData): Promise<void> {
    if (session.phase === 'closed') return;
    const raw = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as Buffer);
    const frame = parseMachineChannelAgentFrame(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    if (session.phase === 'challenge') {
      await this.authenticate(session, frame);
      return;
    }

    this.assertCurrentSession(session);
    const grant = session.grant!;
    if (!('connection' in frame) || !('credential' in frame) || !('credentialEpoch' in frame)
      || !session.connection || !sameMachineChannelConnection(frame.connection, session.connection)
      || frame.credential !== grant.credential || frame.credentialEpoch !== grant.machine.credentialEpoch) {
      throw new MachineAuthenticationError();
    }
    switch (frame.kind) {
      case 'machine.capacity-policy.request':
        return this.requestPendingPolicy(session, frame);
      case 'machine.capacity-policy.installed':
        return this.pendingPolicyInstalled(session, frame);
      case 'machine.capacity-report':
        return this.closedCapacityReport(session, frame);
      case 'machine.heartbeat':
      case 'operation.observed': {
        const machine = await this.auth.authorizeCredential(grant.machine.id, grant.machine.credentialEpoch, frame.credential);
        this.assertCurrentSession(session);
        this.assertBinding(machine, frame.assignment);
        await this.observe(session, machine, frame);
        if (frame.kind === 'machine.heartbeat') await this.offerPendingPolicy(session);
        return;
      }
      default:
        throw new MachineAuthenticationError();
    }
  }

  private async requestPendingPolicy(session: Session, message: Pick<PendingMachineCapacityRequestFrame, 'credential' | 'assignment'>): Promise<void> {
    this.assertCurrentSession(session);
    const grant = session.grant!;
    if (message.credential !== grant.credential || !session.connection) throw new MachineAuthenticationError();
    const machine = await this.auth.authorizeCredential(grant.machine.id, grant.machine.credentialEpoch, message.credential);
    this.assertCurrentSession(session);
    this.assertBinding(machine, message.assignment);
    await this.connections.assertCurrent(machine, session.connection);
    this.assertCurrentSession(session);
    session.pendingPolicyRequested = true;
    await this.offerPendingPolicy(session);
  }

  private async offerPendingPolicy(session: Session): Promise<void> {
    if (!this.registrations || !session.pendingPolicyRequested) return;
    this.assertCurrentSession(session);
    const machine = await this.assertConnected(session.grant!.machine.id, session.id);
    const connection = session.connection!;
    let handoff: PendingMachineCapacityHandoff | null;
    try { handoff = await this.registrations.pendingForConnection(machine, connection); }
    catch (error) {
      if (error instanceof PendingMachineCapacityUnavailableError) {
        return;
      }
      throw error;
    }
    this.assertCurrentSession(session);
    if (!handoff || session.installedPolicyDigest === handoff.policyDigest) return;
    this.assertBinding(machine, handoff.policy.assignment);
    if (session.pendingPolicy) return; // One in-flight offer per session; a failed/unknown install is never silently retried.
    const prepared = await this.preparePendingOffer(session, machine, connection, handoff);
    if (!prepared) return;
    const id = randomUUID();
    session.pendingPolicy = { id, handoff: prepared };
    const frame = { version: 3 as const, id, kind: 'machine.capacity-policy.pending' as const,
      connection, credentialEpoch: machine.credentialEpoch, handoff: prepared };
    parseMachineChannelServerFrame(JSON.stringify(frame));
    this.send(session, frame);
  }

  private async preparePendingOffer(session: Session, machine: ExecutionMachineIdentity, connection: MachineConnectionFence,
    handoff: PendingMachineCapacityHandoff): Promise<PendingMachineCapacityHandoff | null> {
    if (!this.registrations) return null;
    let prepared: PendingMachineCapacityHandoff | null;
    try { prepared = await this.registrations.prepareForConnection(machine, connection); }
    catch (error) {
      if (error instanceof PendingMachineCapacityUnavailableError) {
        return null;
      }
      throw error;
    }
    this.assertCurrentSession(session);
    if (!prepared || JSON.stringify(prepared) !== JSON.stringify(handoff)) return null;
    if (session.pendingPolicy || session.installedPolicyDigest === prepared.policyDigest) return null;

    return prepared;
  }

  private async pendingPolicyInstalled(session: Session, message: Pick<PendingMachineCapacityInstalledFrame, 'credential' | 'assignment' | 'requestId' | 'receipt'>): Promise<void> {
    this.assertCurrentSession(session);
    const grant = session.grant!, pending = session.pendingPolicy;
    if (!pending || !this.registrations || message.requestId !== pending.id || message.credential !== grant.credential) throw new MachineAuthenticationError();
    const machine = await this.auth.authorizeCredential(grant.machine.id, grant.machine.credentialEpoch, message.credential);
    this.assertCurrentSession(session);
    this.assertBinding(machine, message.assignment);
    const handoff = await this.registrations.pendingForConnection(machine, session.connection!);
    this.assertCurrentSession(session);
    if (session.pendingPolicy !== pending || JSON.stringify(handoff) !== JSON.stringify(pending.handoff)
      || JSON.stringify(message.receipt) !== JSON.stringify(pendingMachineCapacityReceipt(pending.handoff))) throw new MachineAuthenticationError();
    session.installedPolicyDigest = pending.handoff.policyDigest;
    session.pendingPolicy = undefined;
    // A durable pending fence acknowledgement never sets readiness, inventory, holds or SQL activation.
  }

  private async closedCapacityReport(session: Session, message: Pick<MachineCapacityReportFrame, 'credential' | 'report'>): Promise<void> {
    this.assertCurrentSession(session);
    const grant = session.grant!, connection = session.connection;
    if (!connection || message.credential !== grant.credential) throw new MachineAuthenticationError();
    const machine = await this.auth.authorizeCredential(grant.machine.id, grant.machine.credentialEpoch, message.credential);
    this.assertCurrentSession(session);
    this.assertBinding(machine, message.report.assignment);
    await this.connections.observeCapacityReport(machine, connection, message.report);
  }

  private async observe(session: Session, machine: ExecutionMachineIdentity, message: Heartbeat | Observation): Promise<void> {
    const connection = session.connection;
    if (!connection) throw new MachineAuthenticationError();
    if (message.kind === 'machine.heartbeat') {
      await this.connections.observe(machine, connection, {
        availableCpuMillis: message.availableCpuMillis,
        availableMemoryBytes: message.availableMemoryBytes, storageReady: message.storageReady,
        ...(session.performance && message.workspacePerformance ? { workspacePerformance: message.workspacePerformance } : {})
      });
      await this.observer.heartbeat?.(machine, message);
    } else {
      await this.connections.assertCurrent(machine, connection);
      await this.observer.observation?.(machine, message, connection);
    }
  }

  private assertCurrentSession(session: Session): void {
    const grant = session.grant;
    if (!grant || session.phase !== 'active' || this.closing || session.socket.readyState !== WebSocket.OPEN
      || this.sessions.get(grant.machine.id) !== session || grant.expiresAt.getTime() <= Date.now()) throw new MachineAuthenticationError();
  }

  private async authenticate(session: Session, message: MachineChannelAgentFrame): Promise<void> {
    let grant: MachineCredentialGrant;
    if (message.kind === 'machine.enroll') grant = await this.auth.enroll(message, session.challenge);
    else if (message.kind === 'machine.authenticate') grant = await this.auth.authenticate(message, session.challenge);
    else if (message.kind === 'machine.rotate') grant = await this.auth.rotate(message, session.challenge);
    else throw new MachineAuthenticationError();
    if (this.isClosed(session)) return;
    const { machineId, connectionId, generation } = await this.connections.claim(grant.machine, session.id, grant.expiresAt);
    session.connection = { machineId, connectionId, generation };
    if (this.isClosed(session)) {
      await this.connections.disconnect(session.connection);
      return;
    }
    const previous = this.sessions.get(grant.machine.id);
    if (previous && previous !== session) previous.socket.close(1008, 'Connection replaced');
    session.grant = grant;
    session.phase = 'active';
    this.sessions.set(grant.machine.id, session);
    clearTimeout(session.deadline);
    session.deadline = setTimeout(() => session.socket.close(1008, 'Credential expired'), Math.max(1, grant.expiresAt.getTime() - Date.now()));
    this.send(session, {
      version: 3, connection: session.connection, id: randomUUID(), kind: 'machine.authorized', ...(session.performance ? { workspacePerformance: 1 as const } : {}), assignment: {
        machineId: grant.machine.id, userId: grant.machine.userId, computerId: grant.machine.computerId,
        assignmentGeneration: grant.machine.assignmentGeneration
      }, credential: grant.credential,
      expiresAt: grant.expiresAt.toISOString(), credentialEpoch: grant.machine.credentialEpoch
    });
    await this.observer.connected?.(grant.machine, session.id);
    await this.offerPendingPolicy(session);
  }

  private isClosed(session: Session): boolean {
    return session.phase === 'closed' || this.closing || session.socket.readyState !== WebSocket.OPEN;
  }

  private assertBinding(machine: ExecutionMachineIdentity, binding: { machineId: string; userId: string; computerId: string; assignmentGeneration: number }) {
    if (binding.machineId !== machine.id || binding.userId !== machine.userId || binding.computerId !== machine.computerId
      || binding.assignmentGeneration !== machine.assignmentGeneration) throw new MachineAuthenticationError();
  }

  private send(session: Session, message: MachineChannelServerFrame): void {
    if (session.socket.readyState !== WebSocket.OPEN) throw new Error('Machine connection is unavailable');
    session.socket.send(JSON.stringify(message));
  }

  private reject(session: Session, error: unknown): void {
    if (session.phase === 'closed') return;
    let code: Extract<MachineChannelServerFrame, { kind: 'machine.rejected' }>['code'] = 'unavailable';
    if (error instanceof MachineAuthenticationError) code = error.code;
    else if (error instanceof MachineFrameError) code = 'invalid_message';
    if (session.socket.readyState === WebSocket.OPEN) this.send(session, { version: 3, id: randomUUID(), kind: 'machine.rejected', code });
    session.socket.close(1008, 'Management request rejected');
  }
}

function assignment(machine: ExecutionMachineIdentity) { return { machineId: machine.id, userId: machine.userId, computerId: machine.computerId, assignmentGeneration: machine.assignmentGeneration }; }
