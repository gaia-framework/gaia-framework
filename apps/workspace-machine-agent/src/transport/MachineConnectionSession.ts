import WebSocket from 'ws';
import { parseMachineChannelAgentFrame, MachineChannelAuthorizedFrameSchema, MachineAssignmentSchema,
  type MachineAssignment, type MachineChannelAgentFrame, type MachineChannelServerFrame,
  type MachineChannelChallenge, type MachineChannelSessionAuthority, sameMachineChannelAssignment,
  parseActiveCapacityAgentFrame, encodeActiveCapacityAgentFrame, type ActiveCapacityAgentFrame } from '@gaia-framework/workspace-machine-protocol';
import type { MachineIdentity } from '../identity/MachineIdentity.js';
import { MachineConnectionIngress } from './MachineConnectionIngress.js';
export type MachineSessionGrant = Extract<MachineChannelServerFrame, { kind: 'machine.authorized' }>;
export type MachineSessionPhase = 'waiting-challenge' | 'waiting-grant' | 'active' | 'retired' | 'closed';
export interface MachineSessionSocket {
  readonly protocol: string; readonly readyState: number;
  send(data: string, callback: (error?: Error) => void): void;
  close(code: number, reason: string): void;
  terminate(): void;
}
export interface MachineSessionTransport extends MachineSessionSocket {
  on(event: 'message', listener: (data: { toString(): string }, binary: boolean) => void): unknown;
  on(event: 'close' | 'error', listener: () => void): unknown;
}

/** Captured physical transport owner. It never sends through a global replacement socket. */
export class MachineConnectionSession {
  readonly ingress = new MachineConnectionIngress();
  phase: MachineSessionPhase = 'waiting-challenge';
  challenge?: MachineChannelChallenge;
  #grant?: MachineSessionGrant;
  #retainedAssignment?: MachineAssignment;
  proofIdentity?: MachineIdentity;
  pendingPolicyObserved = false;
  readonly commitId: null = null;
  private control: Promise<void> = Promise.resolve();
  private readonly pending = new Set<Promise<unknown>>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private expiry?: ReturnType<typeof setTimeout>;
  private grantReceipt?: Readonly<{ expiresAt: string; deadline: number }>;

  constructor(readonly socket: MachineSessionSocket, readonly candidate: boolean) {}

  get grant(): MachineSessionGrant | undefined { return this.#grant; }

  get retainedAssignment(): MachineAssignment {
    this.assertGrant();
    return this.#retainedAssignment!;
  }

  /** Actual listener receipt only; capture once before queueing, validation or any grant-dependent effect. */
  captureGrantExpiry(expiresAt: string, receipt: { readonly wall: number; readonly monotonic: number }): void {
    this.assertLive();
    if (this.grantReceipt || this.phase !== 'waiting-grant'
      || !Number.isSafeInteger(receipt.wall) || !Number.isFinite(receipt.monotonic)) throw new Error('Physical grant receipt is not pending');
    const deadline = receipt.monotonic + (Date.parse(expiresAt) - receipt.wall);
    if (!Number.isFinite(deadline)) throw new Error('Physical grant receipt clock is invalid');
    const captured = Object.freeze({ expiresAt, deadline });
    this.grantReceipt = captured;
    this.assertLive();
    const remaining = Math.min(Date.parse(expiresAt) - Date.now(), deadline - performance.now());
    this.expiry = setTimeout(() => {
      if (this.live && this.grantReceipt === captured) this.close();
    }, Math.max(0, remaining));
  }

  installGrant(input: MachineSessionGrant, retainedAssignment: MachineAssignment = input.assignment): void {
    this.assertLive();
    if (this.#grant || this.phase !== 'waiting-grant') throw new Error('Physical grant installation is not pending');
    const grant = MachineChannelAuthorizedFrameSchema.parse(input);
    const retained = MachineAssignmentSchema.parse(retainedAssignment);
    if (!sameMachineChannelAssignment(retained, grant.assignment)) throw new Error('Retained physical assignment differs');
    if (!this.grantReceipt || this.grantReceipt.expiresAt !== grant.expiresAt) throw new Error('Physical grant lacks its original receipt');
    this.#grant = Object.freeze({ ...grant, connection: Object.freeze({ ...grant.connection }), assignment: Object.freeze({ ...grant.assignment }) });
    this.#retainedAssignment = Object.freeze(retained);
  }

  get live(): boolean { return this.phase !== 'closed' && this.phase !== 'retired'; }

  assertLive(): void {
    if (!this.live || this.socket.readyState !== WebSocket.OPEN) throw new Error('Physical machine session is unavailable');
    if (this.grantReceipt && (Date.parse(this.grantReceipt.expiresAt) <= Date.now()
      || performance.now() >= this.grantReceipt.deadline)) throw new Error('Physical machine grant receipt expired');
  }

  assertGrant(grant = this.grant): MachineSessionGrant {
    this.assertLive();
    if (!grant || this.grant !== grant || Date.parse(grant.expiresAt) <= Date.now()
      || !this.grantReceipt || performance.now() >= this.grantReceipt.deadline) throw new Error('Physical machine grant expired or changed');
    return grant;
  }

  activeAuthority(): MachineChannelSessionAuthority {
    const grant = this.assertGrant();
    if (this.phase !== 'active' || !this.ingress.isOpen) throw new Error('Physical machine ingress is not active');
    return { phase: 'active', connection: grant.connection, assignment: grant.assignment,
      credentialEpoch: grant.credentialEpoch, commitId: this.commitId, expiresAt: grant.expiresAt };
  }

  /** Checks the captured grant after awaits; quiescing may finish only already accepted entries. */
  assertAccepted(grant: MachineSessionGrant): void {
    this.assertGrant(grant);
    if (this.phase !== 'active') throw new Error('Accepted machine session changed');
  }

  send(message: MachineChannelAgentFrame): Promise<void> {
    this.assertLive();
    const parsed = parseMachineChannelAgentFrame(JSON.stringify(message));
    if (!['machine.authenticate', 'machine.heartbeat', 'machine.capacity-policy.request', 'machine.capacity-policy.installed', 'machine.capacity-report'].includes(parsed.kind)) throw new Error('Unsupported initial native frame');
    if ('credential' in parsed) {
      const grant = this.assertGrant();
      if (parsed.credential !== grant.credential) throw new Error('Machine frame uses another physical grant');
      if (parsed.credentialEpoch !== grant.credentialEpoch) throw new Error('Machine frame uses another credential epoch');
      if ('connection' in parsed && (JSON.stringify(parsed.connection) !== JSON.stringify(grant.connection)
        || !sameMachineChannelAssignment(parsed.assignment, grant.assignment))) throw new Error('Machine frame uses another physical fence');
    }

    return this.track(new Promise<void>((resolve, reject) => {
      this.socket.send(JSON.stringify(parsed), error => { if (error) reject(error); else resolve(); });
    }));
  }

  /** Distinct active protocol send through THIS captured transport and original accepted grant. */
  sendActiveCapacity(message: ActiveCapacityAgentFrame, originalGrant: MachineSessionGrant): Promise<void> {
    this.assertAccepted(originalGrant);
    const bytes = encodeActiveCapacityAgentFrame(message), parsed = parseActiveCapacityAgentFrame(bytes);
    if (parsed.kind === 'capacity.native-ready' || parsed.kind === 'capacity.native-active') this.activeAuthority();
    if (parsed.credential !== originalGrant.credential || !sameMachineChannelAssignment(parsed.assignment, originalGrant.assignment)) {
      throw new Error('Active capacity frame uses another original physical grant');
    }
    const original = new Promise<void>((resolve, reject) => {
      this.socket.send(bytes, error => { if (error) reject(error); else resolve(); });
    });
    const accepted = original.then(() => { this.assertAccepted(originalGrant); });

    return this.track(accepted);
  }

  track<T>(pending: Promise<T>): Promise<T> {
    this.pending.add(pending);
    void pending.then(() => this.pending.delete(pending), () => this.pending.delete(pending));
    return pending;
  }

  enqueue(operation: () => Promise<void>): Promise<void> {
    const pending = this.control.then(async () => { if (this.live) await operation(); });
    this.control = pending.then(() => undefined, () => undefined);
    return this.track(pending);
  }

  later(milliseconds: number, operation: () => void): void {
    if (!this.live || !Number.isFinite(milliseconds) || milliseconds < 0) throw new Error('Invalid physical session timer');
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      if (this.live) operation();
    }, milliseconds);
    this.timers.add(timer);
  }

  clearTimers(): void {
    for (const timer of this.timers) {
    clearTimeout(timer);
  }
  this.timers.clear();
  }

  expire(operation: () => void): void {
    const grant = this.assertGrant();
    clearTimeout(this.expiry);
    const remaining = Math.min(Date.parse(grant.expiresAt) - Date.now(), this.grantReceipt!.deadline - performance.now());
    this.expiry = setTimeout(() => { if (this.live && this.grant === grant) operation(); }, Math.max(0, remaining));
  }

  close(): void {
    if (!this.live) return;
    this.ingress.cancel();
    this.clearTimers();
    clearTimeout(this.expiry);
    this.phase = 'closed';
    this.socket.close(1000, 'Initial native machine session closed');
  }

  terminate(): void {
    this.close();
    this.socket.terminate();
  }

  async drain(): Promise<void> {
    this.ingress.close();
    await this.ingress.drain();
    while (this.pending.size) await Promise.allSettled(this.pending);
  }
}
