import type { MachineIdentity } from '../identity/MachineIdentity.js';
import { randomInt, randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { MACHINE_NATIVE_SUBPROTOCOL, MAX_MACHINE_FRAME_BYTES, parseMachineChannelInitialChallenge, parseMachineChannelServerFrame,
  MachineAssignmentSchema, MachineChannelCapacityObservationSchema, sameMachineChannelAssignment, pendingMachineCapacityReceipt,
  parseActiveCapacityServerFrame, type MachineChannelServerFrame, type MachineChannelChallenge, type MachineChannelCapacityObservation,
  type MachineAssignment, type MachineCapacityReport, type PendingMachineCapacityReceipt } from '@gaia-framework/workspace-machine-protocol';
import type { MachineConnectionOptions, ActiveCapacityResponse, MachineActiveCapacityTransport } from './MachineConnection.js';
import { MachineConnectionSession, type MachineSessionGrant } from './MachineConnectionSession.js';
type Kind<K extends MachineChannelServerFrame['kind']> = Extract<MachineChannelServerFrame, { kind: K }>;
interface FrameReceipt { readonly wall: number; readonly monotonic: number }
export interface InitialNativeMachineConnectionOptions extends MachineConnectionOptions {
  activeCapacity: MachineActiveCapacityTransport;
  revalidateStartup: () => Promise<void>;
}

/** Genuine installed initial-v3 transport. The ordinary v1/GUI owner remains a separate unchanged implementation. */
export class MachineInitialNativeConnection {
  private readonly identity: MachineIdentity;
  private active?: MachineConnectionSession;
  private sole?: MachineConnectionSession;
  private readonly sessions = new Set<MachineConnectionSession>();
  private readonly pendingIo = new Set<Promise<unknown>>();
  private readonly soleChallenges = new WeakMap<MachineConnectionSession, { frame: MachineChannelChallenge; deadline: number; pending: boolean }>();
  private readonly capacityFrozenAt = new WeakMap<MachineConnectionSession, number>();
  private readonly seals = new WeakMap<MachineConnectionSession, Promise<void>>();
  private sealFailure?: { cause: unknown };
  private stopped = true;
  private generation = 0;
  private draining?: Promise<void>;
  private retry?: ReturnType<typeof setTimeout>;
  private attempts = 0;

  constructor(private readonly options: InitialNativeMachineConnectionOptions) {
    if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('Initial native transport requires Linux amd64');
    const endpoint = new URL(options.endpoint);
    if (endpoint.protocol !== 'wss:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error('Authenticated WSS required');
    this.identity = options.identity;
  }

  async start(): Promise<void> {
    if (this.draining) throw new Error('Initial native transport is draining');
    if (this.sealFailure) throw this.sealFailure.cause;
    if (!this.stopped) return;
    this.stopped = false;
    const generation = ++this.generation;
    try {
      await this.track(this.initialize(generation));
    } catch (error) {
      if (generation === this.generation) this.stopped = true;
      throw error;
    }
  }

  private async initialize(generation: number): Promise<void> {
    const assignment = await this.options.state.read('identity', 'assignment.json');
    if (generation !== this.generation) return;

    if (!assignment || await this.identity.pendingRotation()) throw new Error('Existing ordinary enrolled identity required');
    if (generation !== this.generation) return;

    await this.options.revalidateStartup();
    if (generation === this.generation) this.open();
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.generation++;
    clearTimeout(this.retry);
    for (const session of this.sessions) {
      session.ingress.close();
      this.freezeActiveCapacity(session);
      const closing = Promise.resolve().then(async () => {
        try {
          await session.drain();
          await this.sealActiveCapacity(session);
        } finally {
          session.terminate();
        }
      });
      void this.track(closing).catch(() => undefined);
    }
    this.sole = undefined;
  }

  async stopAndDrain(): Promise<void> {
    this.stop();
    this.draining ??= this.drain();
    try { await this.draining; } finally { this.draining = undefined; }
  }

  private async drain(): Promise<void> {
    while (this.pendingIo.size || this.sessions.size) {
      await Promise.allSettled([...this.pendingIo, ...[...this.sessions].map(session => session.drain())]);
      for (const session of this.sessions) if (!session.live) this.sessions.delete(session);
    }
    await this.options.activeCapacity.drain();
    if (this.sealFailure) throw this.sealFailure.cause;
  }

  requestKeyRotation(): Promise<void> {
    return Promise.reject(new Error('Initial native transport does not support rotation or renewal'));
  }

  private open(): void {
    if (this.stopped || this.active || this.sole || this.sessions.size) throw new Error('Initial native physical slot occupied');
    this.options.onState?.('connecting');
    if (this.stopped) return;
    const socket = new WebSocket(this.options.endpoint, [MACHINE_NATIVE_SUBPROTOCOL], { ca: this.options.ca,
      rejectUnauthorized: true, handshakeTimeout: 10_000, maxPayload: MAX_MACHINE_FRAME_BYTES, perMessageDeflate: false });
    const session = new MachineConnectionSession(socket, false);
    this.sessions.add(session);
    this.sole = session;
    socket.on('error', () => {});
    socket.on('close', () => this.disconnected(session));
    socket.on('message', (data, binary) => {
      if (this.stopped || !session.live) return;
      try {
        if (binary || !Buffer.isBuffer(data)) throw new Error('Invalid native frame encoding');
        this.receive(session, new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data));
      } catch { this.fail(session); }
    });
    session.later(10_000, () => { if (session.phase === 'waiting-challenge') this.fail(session); });
  }

  private receive(session: MachineConnectionSession, text: string): void {
    const receipt: FrameReceipt = { wall: Date.now(), monotonic: performance.now() };
    if (Buffer.byteLength(text) > MAX_MACHINE_FRAME_BYTES) throw new Error('Native frame exceeds bound');
    const envelope: unknown = JSON.parse(text);
    if (envelope && typeof envelope === 'object' && 'version' in envelope && envelope.version === 4) {
      this.receiveActiveCapacity(session, text, receipt);
      return;
    }
    const frame = session.phase === 'waiting-challenge'
      ? parseMachineChannelInitialChallenge(session.socket.protocol, text) : parseMachineChannelServerFrame(text);
    if (frame.kind === 'machine.authorized') this.observeAuthorityReceipt(session, frame, receipt);
    if (frame.kind === 'machine.capacity-policy.pending' && session.phase === 'active') {
      this.admitPolicy(session, frame);
      return;
    }
    this.watch(session, session.enqueue(async () => {
      if (frame.kind === 'machine.challenge') return this.challenge(session, frame, receipt);
      if (frame.kind === 'machine.authorized') return this.authorizeSole(session, frame);
      if (frame.kind === 'machine.capacity-policy.pending') {
        this.admitPolicy(session, frame);
        return;
      }
      if (frame.kind === 'machine.rejected') {
        if (frame.code === 'expired' || frame.code === 'unavailable') {
          this.fail(session);
          return;
        }
        this.stop();
        this.options.onState?.(frame.code === 'revoked' ? 'revoked' : 'unauthorized');
        return;
      }
      throw new Error('Unsupported initial native control');
    }));
  }

  private async challenge(session: MachineConnectionSession, frame: MachineChannelChallenge, receipt: FrameReceipt): Promise<void> {
    if (this.sole !== session || session.phase !== 'waiting-challenge' || frame.serverAudience !== this.options.endpoint
      || Date.parse(frame.expiresAt) <= receipt.wall) throw new Error('Initial native challenge differs');
    session.challenge = frame;
    const original = { frame, deadline: receipt.monotonic + Date.parse(frame.expiresAt) - receipt.wall, pending: true };
    this.soleChallenges.set(session, original);
    session.later(Math.max(0, Math.min(Date.parse(frame.expiresAt) - Date.now(), original.deadline - performance.now())), () => {
      if (original.pending) this.fail(session);
    });
    session.phase = 'waiting-grant';
    session.proofIdentity = this.identity;
    await this.revalidate(session);
    await session.send({ version: 3, id: randomUUID(), kind: 'machine.authenticate', machineId: this.identity.machineId,
      publicKey: this.identity.publicKey, nonce: frame.nonce, signature: this.identity.proof(frame, this.options.endpoint, 'authenticate') });
  }

  private observeAuthorityReceipt(session: MachineConnectionSession, frame: MachineSessionGrant, receipt: FrameReceipt): void {
    const original = this.soleChallenges.get(session);
    if (this.sole !== session || this.active || session.phase !== 'waiting-grant' || !original?.pending
      || original.frame !== session.challenge || Date.parse(original.frame.expiresAt) <= receipt.wall || original.deadline <= receipt.monotonic) throw new Error('Initial native grant missed original challenge');
    this.checkSoleGrant(session, frame);
    session.captureGrantExpiry(frame.expiresAt, receipt);
    original.pending = false;
  }

  private activate(session: MachineConnectionSession): void {
    const grant = session.assertGrant(), ttl = Date.parse(grant.expiresAt) - Date.now();
    session.expire(() => this.fail(session));
    this.heartbeat(session, Math.max(50, Math.min(15_000, ttl / 2)));
  }

  private receiveActiveCapacity(session: MachineConnectionSession, text: string, receipt: FrameReceipt): void {
    const owner = this.options.activeCapacity;
    if (!owner || this.stopped || this.active !== session || session.phase !== 'active') throw new Error('Active capacity lacks the original winning session');
    const grant = session.assertGrant();
    session.activeAuthority();
    const frame = parseActiveCapacityServerFrame(text);
    if (frame.credentialEpoch !== grant.credentialEpoch) throw new Error('Active capacity credential epoch differs');
    const assignment = session.retainedAssignment;
    if (frame.kind === 'capacity.activate-begin') {
      this.assertRetainedAssignment(assignment, frame.header.policy.assignment);
      if (frame.header.current.connectionId !== grant.connection.connectionId
        || frame.header.current.connectionGeneration !== grant.connection.generation
        || frame.header.current.credentialEpoch !== grant.credentialEpoch) throw new Error('Active challenge physical route differs');
    } else if (frame.kind === 'capacity.activate-commit') {
      this.assertRetainedAssignment(assignment, frame.activation.current.assignment);
      if (frame.activation.current.connectionId !== grant.connection.connectionId
        || frame.activation.current.connectionGeneration !== grant.connection.generation
        || frame.activation.current.credentialEpoch !== grant.credentialEpoch) throw new Error('Active commit physical route differs');
    } else if (frame.kind === 'capacity.operation-dispatch') {
      this.assertRetainedAssignment(assignment, frame.operation.binding);
    }
    const physical = Object.freeze({ connection: grant.connection, assignment,
      credentialEpoch: grant.credentialEpoch, receipt: Object.freeze({ ...receipt }) });
    const assertCurrent = () => {
      if (this.stopped || this.active !== session) throw new Error('Original active capacity session changed');
      session.assertGrant(grant);
      session.activeAuthority();
    };
    // Captures the SAME grant and its unchanged expiry; quiesce may finish only original accepted work.
    const assertAccepted = () => { session.assertAccepted(grant); };
    const respond = (value: ActiveCapacityResponse) => {
      session.assertAccepted(grant);
      if (value.kind === 'capacity.native-ready' || value.kind === 'capacity.native-active') assertCurrent();
      // This is an outbound DTO; the original session encodes and strictly validates
      // canonical wire bytes while retaining the SAME grant/socket callback.
      return session.sendActiveCapacity({ ...value, version: 4, id: randomUUID(), credential: grant.credential, assignment }, grant);
    };
    // End owns the potentially long native READY→COMMIT obligation in ingress. COMMIT itself stays on
    // the physical control queue so it can settle that original obligation without waiting on itself.
    assertCurrent();
    if (frame.kind === 'capacity.activate-end' || frame.kind === 'capacity.operation-dispatch') {
      // Reserve ingress in this receive turn, before a following barrier can freeze it.
      const accepted = session.ingress.accept(() => owner.accept(frame, physical, assertCurrent, respond, assertAccepted));
      this.watch(session, accepted);
    } else {
      // The coordinator serializes control work. COMMIT must not wait behind the END obligation it completes.
      const completed = owner.accept(frame, physical, assertCurrent, respond, assertAccepted);
      this.watch(session, completed);
    }
  }

  private freezeActiveCapacity(session: MachineConnectionSession): void {
    const grant = session.grant;
    const owner = this.options.activeCapacity;
    if (!grant || !owner) return;
    if (!this.capacityFrozenAt.has(session)) this.capacityFrozenAt.set(session, performance.now());
    owner.freeze?.({ connection: grant.connection, assignment: grant.assignment, credentialEpoch: grant.credentialEpoch });
  }

  private sealActiveCapacity(session: MachineConnectionSession): Promise<void> {
    const existing = this.seals.get(session);
    if (existing) return existing;

    // Service shutdown and the socket's close event can both arrive for the same grant.
    const seal = Promise.resolve().then(() => this.sealPhysicalGrant(session)).catch(error => {
      this.sealFailure ??= { cause: error };
      throw error;
    });
    this.seals.set(session, seal);
    return seal;
  }

  private async sealPhysicalGrant(session: MachineConnectionSession): Promise<void> {
    const grant = session.grant;
    const owner = this.options.activeCapacity;
    if (!grant || !owner) return;
    const physical = { connection: grant.connection, assignment: grant.assignment, credentialEpoch: grant.credentialEpoch };
    // Elapsed cleanup time cannot change an early disconnect into an expired attempt.
    // The native owner also retains expiry observed by original work during the drain.
    if (!this.stopped && owner.hasExpiredUnpublishedActivation?.(physical, this.capacityFrozenAt.get(session))) {
      this.stop();
      this.options.onState?.('activation_expired');
    }
    if (!this.stopped && owner.hasUnpublishedPhaseWrite?.(physical)) {
      // Callers have drained the SAME accepted ingress. No new socket may
      // turn its unresolved durable phase into a fresh activation attempt.
      this.stop();
      this.options.onState?.('recovery_required');
    }
    await owner.seal(physical);
  }

  private async authorizeSole(session: MachineConnectionSession, grant: MachineSessionGrant): Promise<void> {
    if (session.candidate || this.sole !== session || this.active || session.phase !== 'waiting-grant') throw new Error('Unexpected sole machine grant');
    this.checkSoleGrant(session, grant);
    await this.revalidate(session);
    const saved = await this.options.state.read('identity', 'assignment.json');
    session.assertLive();
    this.checkSoleGrant(session, grant);
    if (!saved) throw new Error('Original enrolled assignment disappeared');
    const retainedAssignment = MachineAssignmentSchema.parse(JSON.parse(saved));
    if (!sameMachineChannelAssignment(retainedAssignment, grant.assignment)) throw new Error('Machine assignment changed');
    session.assertLive();
    this.checkSoleGrant(session, grant);
    await this.revalidate(session);
    await this.options.onAuthorized?.();
    session.assertLive();
    this.checkSoleGrant(session, grant);
    await this.revalidate(session);
    session.installGrant(grant, retainedAssignment);
    session.phase = 'active';
    session.ingress.open();
    this.active = session;
    this.sole = undefined;
    this.attempts = 0;
    this.options.onState?.('authorized');
    this.activate(session);
    if (this.options.pendingCapacityPolicyHandoff === true) await session.send({ ...this.credentials(session),
      kind: 'machine.capacity-policy.request' });
    this.report(session);
  }

  private checkSoleGrant(session: MachineConnectionSession, grant: MachineSessionGrant): void {
    session.assertLive();
    if (!session.proofIdentity || grant.assignment.machineId !== session.proofIdentity.machineId.toLowerCase()
      || grant.connection.connectionId !== session.challenge?.connectionId || Date.parse(grant.expiresAt) <= Date.now()) throw new Error('Machine grant differs from physical challenge');
  }

  private heartbeat(session: MachineConnectionSession, delay: number): void {
    session.later(delay, () => {
      if (this.active !== session || session.phase !== 'active' || !session.ingress.isOpen) return;
      try {
        this.report(session);
        this.heartbeat(session, delay);
      }
      catch { this.fail(session); }
    });
  }

  private async policy(session: MachineConnectionSession, grant: MachineSessionGrant, frame: Kind<'machine.capacity-policy.pending'>): Promise<void> {
    if (this.options.pendingCapacityPolicyHandoff !== true) throw new Error('Pending policy handoff is disabled');
    session.pendingPolicyObserved = true;
    const assertCurrent = () => session.assertAccepted(grant);
    let receipt: PendingMachineCapacityReceipt;
    try {
      if (!this.options.installPendingCapacity) throw new Error('Pending policy persistence is unavailable');
      receipt = await this.options.installPendingCapacity(frame.handoff, session.retainedAssignment, assertCurrent);
    } catch {
      session.assertAccepted(grant);
      await this.unavailable(session);
      return;
    }
    assertCurrent();
    if (JSON.stringify(receipt) !== JSON.stringify(pendingMachineCapacityReceipt(frame.handoff))) throw new Error('Pending policy receipt changed');
    await session.send({ ...this.credentials(session), kind: 'machine.capacity-policy.installed', requestId: frame.id, receipt });
    assertCurrent();
    if (this.options.activeCapacity) {
      session.activeAuthority();
      await session.sendActiveCapacity({ version: 4, id: randomUUID(), kind: 'capacity.activate-request',
        credential: grant.credential, assignment: session.retainedAssignment, policyDigest: frame.handoff.policyDigest }, grant);
    }
  }

  private report(session: MachineConnectionSession): void {
    if (session.phase !== 'active' || !session.ingress.isOpen) return;
    const grant = session.assertGrant();
    this.watch(session, session.ingress.accept(async () => {
      session.assertAccepted(grant);
      const observation = await this.capacity(session);
      session.assertAccepted(grant);
      if (observation.kind === 'closed-capacity') await session.send({ ...this.credentials(session), kind: 'machine.capacity-report', report: observation.report });
      else await session.send({ ...this.credentials(session), kind: 'machine.heartbeat', availableCpuMillis: observation.availableCpuMillis,
        availableMemoryBytes: observation.availableMemoryBytes, storageReady: observation.storageReady });
    }));
  }

  private async capacity(session: MachineConnectionSession): Promise<MachineChannelCapacityObservation> {
    const grant = session.assertGrant();
    const zero: MachineChannelCapacityObservation = { kind: 'legacy-net-free', availableCpuMillis: 0, availableMemoryBytes: 0, storageReady: false };
    if (session.pendingPolicyObserved) return zero;
    let report: MachineCapacityReport | undefined;
    try { report = await this.options.closedCapacityReport?.(session.retainedAssignment); }
    catch { return zero; }
    session.assertGrant(grant);
    if (report) {
      if (!sameMachineChannelAssignment(report.assignment, grant.assignment)) throw new Error('Capacity assignment differs');
      return MachineChannelCapacityObservationSchema.parse({ kind: 'closed-capacity', report });
    }
    const capacity = await this.options.capacity();
    session.assertGrant(grant);

    return MachineChannelCapacityObservationSchema.parse({ kind: 'legacy-net-free', ...capacity });
  }

  private async unavailable(session: MachineConnectionSession): Promise<void> {
    await session.send({ ...this.credentials(session), kind: 'machine.heartbeat', availableCpuMillis: 0, availableMemoryBytes: 0, storageReady: false });
  }

  private credentials(session: MachineConnectionSession) {
    const grant = session.assertGrant();
    return { version: 3 as const, id: randomUUID(), connection: grant.connection, assignment: grant.assignment,
      credentialEpoch: grant.credentialEpoch, credential: grant.credential };
  }

  private admitPolicy(session: MachineConnectionSession, frame: Kind<'machine.capacity-policy.pending'>): void {
    const grant = session.assertGrant();
    session.activeAuthority();
    if (this.active !== session || frame.handoff.version !== 1 || frame.credentialEpoch !== grant.credentialEpoch
      || JSON.stringify(frame.connection) !== JSON.stringify(grant.connection)
      || !sameMachineChannelAssignment(frame.handoff.policy.assignment, session.retainedAssignment)) throw new Error('Initial policy fence differs');
    this.watch(session, session.ingress.accept(() => this.policy(session, grant, frame)));
  }

  private assertRetainedAssignment(retained: MachineAssignment, input: MachineAssignment): void {
    if (retained.machineId !== input.machineId || retained.computerId !== input.computerId || retained.userId !== input.userId
      || retained.assignmentGeneration !== input.assignmentGeneration) throw new Error('Original retained assignment differs');
  }

  private async revalidate(session: MachineConnectionSession): Promise<void> {
    await this.options.revalidateStartup();
    session.assertLive();
  }

  private fail(session: MachineConnectionSession): void { session.close(); }

  private disconnected(session: MachineConnectionSession): void {
    this.freezeActiveCapacity(session);
    session.close();
    if (this.sole === session) this.sole = undefined;
    if (this.active === session) {
      this.active = undefined;
      this.options.onState?.('disconnected');
    }
    void this.track(session.drain().then(async () => {
      await this.sealActiveCapacity(session);
      this.sessions.delete(session);
      if (this.stopped || this.active || this.sole || this.sessions.size) return;
      const minimum = this.options.reconnectMinMs ?? 500, maximum = this.options.reconnectMaxMs ?? 30_000;
      const delay = Math.min(maximum, minimum * 2 ** Math.min(this.attempts++, 6));
      this.retry = setTimeout(() => { if (!this.stopped) this.open(); }, delay + randomInt(Math.max(1, Math.ceil(delay / 4))));
    })).catch(() => {
      this.stopped = true;
      this.options.onState?.('recovery_required');
    });
  }

  private watch(session: MachineConnectionSession, pending: Promise<unknown>): void { void session.track(pending).catch(() => this.fail(session)); }

  private track<T>(pending: Promise<T>): Promise<T> {
    this.pendingIo.add(pending);
    void pending.then(() => this.pendingIo.delete(pending), () => this.pendingIo.delete(pending));
    return pending;
  }
}
