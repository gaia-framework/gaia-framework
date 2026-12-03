import WebSocket from 'ws';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { MACHINE_NATIVE_SUBPROTOCOL, MAX_MACHINE_FRAME_BYTES, parseMachineChannelInitialChallenge, parseMachineChannelServerFrame,
  parseMachineChannelAgentFrame, sameMachineChannelAssignment, nativeInitialDispositionDigest,
  type MachineChannelServerFrame, type NativeInitialArmDisposition, type NativeInitialDispositionCompletion,
  type MachineAssignment } from '@gaia-framework/workspace-machine-protocol';
import type { MachineIdentity } from '../../identity/MachineIdentity.js';
import type { MachineAgentConfig } from '../../config/MachineAgentConfig.js';

type Grant = Extract<MachineChannelServerFrame, { kind: 'machine.authorized' }>;
type Reply = Extract<MachineChannelServerFrame, { kind: 'machine.native-initial-disposition' | 'machine.native-initial-disposition.completed' }>;

/** One ordinary proof/grant, one disposition action, positive socket closure. It never
 * requests a pending policy or sends READY/ACTIVE, and grants no workspace admission. */
export class MachineInitialArmDispositionClient {
  constructor(private readonly config: MachineAgentConfig, private readonly identity: MachineIdentity,
    private readonly assignment: MachineAssignment, private readonly revalidate: () => Promise<void>) {}

  async fetch(recoveryId: string): Promise<NativeInitialArmDisposition> {
    const reply = await this.exchange(recoveryId);
    if (reply.kind !== 'machine.native-initial-disposition' || reply.disposition.recoveryId !== recoveryId) unavailable();
    return reply.disposition;
  }

  async complete(disposition: NativeInitialArmDisposition, completion: NativeInitialDispositionCompletion): Promise<void> {
    const reply = await this.exchange(disposition.recoveryId, { dispositionSha256: nativeInitialDispositionDigest(disposition), completion });
    if (reply.kind !== 'machine.native-initial-disposition.completed' || reply.recoveryId !== disposition.recoveryId
      || reply.dispositionSha256 !== nativeInitialDispositionDigest(disposition)
      || JSON.stringify(reply.completion) !== JSON.stringify(completion)) unavailable();
  }

  private async exchange(recoveryId: string, completed?: { dispositionSha256: string; completion: NativeInitialDispositionCompletion }): Promise<Reply> {
    await this.revalidate();
    const socket = new WebSocket(this.config.endpoint, [MACHINE_NATIVE_SUBPROTOCOL], { ca: this.config.caPem,
      rejectUnauthorized: true, handshakeTimeout: 10_000, maxPayload: MAX_MACHINE_FRAME_BYTES, perMessageDeflate: false });
    let stopped = false, settled = false, grant: Grant | undefined, grantDeadline = 0;
    let challenge: Extract<MachineChannelServerFrame, { kind: 'machine.challenge' }> | undefined, challengeDeadline = 0;
    let requestId: string | undefined, serial = Promise.resolve();
    let resolve!: (reply: Reply) => void, reject!: (error: unknown) => void;
    const result = new Promise<Reply>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    void result.catch(() => undefined);
    const closed = new Promise<void>(yes => socket.once('close', () => {
      stopped = true;
      yes();
      if (!settled) fail();
    }));
    const fail = () => {
      if (!settled) {
      settled = true;
      reject(new Error('Authenticated initial arm disposition is unavailable'));
    }
      socket.close();
    };
    const deadline = performance.now() + 30_000;
    const current = () => {
      if (stopped || socket.readyState !== WebSocket.OPEN || performance.now() >= deadline
        || grant && (Date.parse(grant.expiresAt) <= Date.now() || performance.now() >= grantDeadline)) unavailable();
    };
    const send = async (value: Parameters<typeof parseMachineChannelAgentFrame>[0]) => {
      current();
      const bytes = JSON.stringify(parseMachineChannelAgentFrame(value));
      await new Promise<void>((yes, no) => socket.send(bytes, error => error ? no(error) : yes()));
      current();
    };
    const receive = async (text: string, wall: number, monotonic: number) => {
      current();
      await this.revalidate();
      current();
      const frame = challenge ? parseMachineChannelServerFrame(text) : parseMachineChannelInitialChallenge(socket.protocol, text);
      if (!challenge) {
        if (frame.kind !== 'machine.challenge' || frame.serverAudience !== this.config.endpoint || Date.parse(frame.expiresAt) <= wall) unavailable();
        challenge = frame;
        challengeDeadline = monotonic + Date.parse(frame.expiresAt) - wall;
        const signature = this.identity.proof(frame, this.config.endpoint, 'authenticate');
        if (performance.now() >= challengeDeadline || Date.now() >= Date.parse(frame.expiresAt)) unavailable();
        await send(JSON.stringify({ version: 3, id: randomUUID(), kind: 'machine.authenticate', machineId: this.identity.machineId,
          publicKey: this.identity.publicKey, nonce: frame.nonce, signature }));
        return;
      }
      if (!grant) {
        if (frame.kind !== 'machine.authorized' || frame.connection.connectionId !== challenge.connectionId
          || !sameMachineChannelAssignment(frame.assignment, this.assignment) || Date.parse(challenge.expiresAt) <= wall
          || monotonic >= challengeDeadline || Date.parse(frame.expiresAt) <= wall) unavailable();
        grant = frame;
        grantDeadline = monotonic + Date.parse(frame.expiresAt) - wall;
        current();
        requestId = randomUUID();
        await send(JSON.stringify({ version: 3, id: requestId, connection: grant.connection, assignment: grant.assignment,
          credentialEpoch: grant.credentialEpoch, credential: grant.credential,
          kind: completed ? 'machine.native-initial-disposition.complete' : 'machine.native-initial-disposition.request',
          recoveryId, ...completed }));
        return;
      }
      if (frame.kind !== 'machine.native-initial-disposition' && frame.kind !== 'machine.native-initial-disposition.completed') unavailable();
      if (frame.kind !== (completed ? 'machine.native-initial-disposition.completed' : 'machine.native-initial-disposition')
        || frame.requestId !== requestId || frame.credentialEpoch !== grant.credentialEpoch
        || JSON.stringify(frame.connection) !== JSON.stringify(grant.connection)) unavailable();
      if (settled) unavailable();
      settled = true;
      resolve(frame);
    };
    socket.on('error', fail);
    socket.on('message', (data, binary) => {
      const wall = Date.now(), monotonic = performance.now();
      if (settled || stopped || binary || !Buffer.isBuffer(data) || data.length > MAX_MACHINE_FRAME_BYTES) {
        fail();
        return;
      }
      let text: string;
      try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data); } catch {
        fail();
        return;
      }
      const pending = serial.then(() => receive(text, wall, monotonic));
      serial = pending.catch(fail);
    });
    const timer = setTimeout(fail, 30_000);
    try { return await result; }
    finally {
      clearTimeout(timer);
      socket.close();
      await closed;
      await serial;
    }
  }
}

function unavailable(): never { throw new Error('Initial arm recovery physical authority changed'); }
