import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { test, type TestContext } from 'node:test';
import WebSocket from 'ws';
import { machineCapacityPolicyDigest, pendingMachineCapacityReceipt, operationDigest, MACHINE_MANAGEMENT_SUBPROTOCOL, type MachineChannelServerFrame, type MachineAssignment, type MachineOperation } from '@gaia-framework/workspace-machine-protocol';
import type { MachineIdentity } from '../identity/MachineIdentity.js';
import type { ProtectedStateDirectory } from '../state/ProtectedStateDirectory.js';
import { MachineConnection, type MachineConnectionOptions, type MachineManagementConnection } from './MachineConnection.js';
import { MachineConnectionSession } from './MachineConnectionSession.js';
import { MachineInitialNativeConnection } from './MachineInitialNativeConnection.js';
import { MachineOperationGate } from '../process/MachineOperationGate.js';
import { MachineHostFileLock } from '../process/MachineHostFileLock.js';
import { ProtectedStateDirectory as ReportStateDirectory } from '../state/ProtectedStateDirectory.js';
import { machineAgentWork } from '../service/machineAgentWork.js';

test('native shutdown drains startup validation without opening a stopped connection', {
  skip: process.platform !== 'linux' || process.arch !== 'x64',
}, async () => {
  const f = fixture();
  const entered = barrier(), release = barrier();
  let validations = 0;
  const connection = new MachineInitialNativeConnection({
    endpoint: 'wss://control.example/machines', identity: f.identity, state: f.state,
    operation: async () => ({ state: 'outcome_unknown' }), capacity: async () => capacity,
    revalidateStartup: async () => {
      validations++;
      entered.resolve();
      await release.promise;
    },
    onState: state => {
      f.states.push(state);
      if (state === 'connecting') connection.stop();
    },
    activeCapacity: { accept: async () => {}, seal: async () => {}, drain: async () => {} },
  });

  const first = connection.start();
  await entered.promise;
  const concurrent = connection.start();
  const { drained } = await assertDraining(connection);
  release.resolve();
  await Promise.all([first, concurrent, drained]);

  assert.equal(validations, 1);
  assert.deepEqual(f.states, []);
});

test('native shutdown closes the original socket and preserves one failed seal across disconnect', {
  skip: process.platform !== 'linux' || process.arch !== 'x64',
}, async t => {
  const f = fixture();
  const failure = new Error('Capacity journal seal unavailable');
  let seals = 0, terminations = 0, drains = 0;
  const connection = new MachineInitialNativeConnection({
    endpoint: 'wss://control.example/machines', identity: f.identity, state: f.state,
    operation: async () => ({ state: 'outcome_unknown' }), capacity: async () => capacity,
    revalidateStartup: async () => {}, activeCapacity: {
      accept: async () => {}, seal: async () => { seals++; throw failure; }, drain: async () => { drains++; },
    },
  });
  const internals = connection as unknown as {
    stopped: boolean; sessions: Set<MachineConnectionSession>; disconnected(session: MachineConnectionSession): void;
  };
  const session = new MachineConnectionSession({
    protocol: '', readyState: WebSocket.OPEN, send() {},
    close() { internals.disconnected(session); }, terminate() { terminations++; },
  }, false);
  t.after(() => session.close());
  const grant = { ...f.grant, version: 3 as const,
    connection: { machineId: f.assignment.machineId, connectionId: randomUUID(), generation: 1 } };
  session.phase = 'waiting-grant';
  session.captureGrantExpiry(grant.expiresAt, { wall: Date.now(), monotonic: performance.now() });
  session.installGrant(grant);
  session.phase = 'active';
  internals.sessions.add(session);
  internals.stopped = false;

  connection.stop();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(terminations, 1);
  await assert.rejects(connection.stopAndDrain(), error => error === failure);
  await assert.rejects(connection.start(), error => error === failure);
  assert.equal(seals, 1);
  assert.equal(drains, 1);
});

interface ConnectionInternals {
  socket?: WebSocket;
  stopped: boolean;
  phase: 'waiting-challenge' | 'waiting-grant' | 'authorized';
  mode: string;
  closeSocket(socket: WebSocket, code: number, reason: string): void;
  refresh?: ReturnType<typeof setTimeout>;
  heartbeat?: ReturnType<typeof setInterval>;
  connect(): void;
  createSocket(): WebSocket;
  queueMessage(socket: WebSocket, text: string, processing: Promise<void>): Promise<void>;
}

function barrier() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
const capacity = { availableCpuMillis: 1000, availableMemoryBytes: 134_217_728, storageReady: true };

/** In-memory sockets/state/identity only; constructor platform validation does not qualify Linux. */
function fixture(overrides: Partial<MachineConnectionOptions> = {}) {
  const assignment = { machineId: randomUUID(), computerId: randomUUID(), userId: 'owner', assignmentGeneration: 1 };
  const states: string[] = [], writes: string[] = [], frames: Record<string, unknown>[] = [], closes: number[] = [];
  const identity = { machineId: assignment.machineId, publicKey: 'a'.repeat(43), pendingRotation: async () => undefined,
    proof: () => 'b'.repeat(86), prepareRotation: async () => undefined } as unknown as MachineIdentity;
  const state = { read: async () => JSON.stringify(assignment), replace: async (_directory: string, name: string) => { writes.push(name); } } as unknown as ProtectedStateDirectory;
  const options: MachineConnectionOptions = { endpoint: 'wss://control.example/machines', identity, state,
    operation: async () => ({ state: 'outcome_unknown' }), capacity: async () => capacity,
    onState: value => states.push(value), ...overrides };
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  let connection: MachineConnection;
  try {
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
    connection = new MachineConnection(options);
  } finally { Object.defineProperty(process, 'platform', platform); }
  const socket = { protocol: MACHINE_MANAGEMENT_SUBPROTOCOL, readyState: WebSocket.OPEN, send: (text: string) => frames.push(JSON.parse(text)),
    close: (code: number) => closes.push(code), terminate: () => undefined } as unknown as WebSocket;
  const internals = connection as unknown as ConnectionInternals;
  internals.socket = socket; internals.stopped = false;
  let processing = Promise.resolve();
  const deliver = (message: MachineChannelServerFrame) => processing = internals.queueMessage(socket, JSON.stringify(message), processing);
  const challenge: MachineChannelServerFrame = { version: 3, connectionId: randomUUID(), id: randomUUID(), kind: 'machine.challenge', nonce: 'c'.repeat(64),
    expiresAt: new Date(Date.now() + 60_000).toISOString(), serverAudience: options.endpoint };
  const grant: Extract<MachineChannelServerFrame, { kind: 'machine.authorized' }> = { version: 3, connection: { machineId: assignment.machineId, connectionId: challenge.connectionId, generation: 1 }, id: randomUUID(), kind: 'machine.authorized', assignment,
    credential: 'd'.repeat(32), credentialEpoch: 1, expiresAt: new Date(Date.now() + 60_000).toISOString() };

  return { connection, internals, socket, identity, state, assignment, states, writes, frames, closes, deliver, challenge, grant };
}

async function assertDraining(connection: MachineManagementConnection) {
  let settled = false;
  const drained = connection.stopAndDrain().then(() => { settled = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, false, 'accepted I/O must retain installation ownership');
  await assert.rejects(connection.start(), /draining/);
  return { drained };
}

test('drain waits for an accepted authorization callback and suppresses post-stop authorization and timers', async () => {
  const entered = barrier(), finish = barrier();
  const f = fixture({ onAuthorized: async () => { entered.resolve(); await finish.promise; } });
  await f.deliver(f.challenge);
  const authorizing = f.deliver(f.grant);
  await entered.promise;
  const { drained } = await assertDraining(f.connection);
  finish.resolve(); await drained; await authorizing;
  assert.deepEqual(f.writes, ['assignment.json']);
  assert(!f.states.includes('authorized'));
  assert.equal(f.frames.filter(frame => frame.kind === 'machine.heartbeat').length, 0);
  assert.equal(f.internals.refresh, undefined); assert.equal(f.internals.heartbeat, undefined);
});

test('drain waits for assignment persistence and does not invoke subsequent authorization callbacks', async () => {
  const entered = barrier(), finish = barrier(); let callbacks = 0;
  const f = fixture({ onAuthorized: async () => { callbacks++; } });
  f.state.replace = async () => { entered.resolve(); await finish.promise; };
  await f.deliver(f.challenge);
  const authorizing = f.deliver(f.grant); await entered.promise;
  const { drained } = await assertDraining(f.connection);
  finish.resolve(); await drained; await authorizing;
  assert.equal(callbacks, 0); assert(!f.states.includes('authorized'));
});

test('a replaced socket cannot finish old authorization or report its capacity through the new socket', async () => {
  const entered = barrier(), finish = barrier(); let calls = 0;
  const f = fixture({ onAuthorized: async () => { entered.resolve(); await finish.promise; }, capacity: async () => { calls++; return capacity; } });
  await f.deliver(f.challenge);
  const authorizing = f.deliver(f.grant); await entered.promise;
  f.internals.socket = { ...f.socket } as WebSocket;
  finish.resolve(); await authorizing;
  assert(!f.states.includes('authorized')); assert.equal(calls, 0);
  await f.connection.stopAndDrain();
});

test('drain waits for a requested key preparation and never restarts the stopped connection', async () => {
  const entered = barrier(), finish = barrier();
  const f = fixture(); await f.deliver(f.challenge); await f.deliver(f.grant);
  f.identity.prepareRotation = async () => { entered.resolve(); await finish.promise; return f.identity; };
  const rotating = f.connection.requestKeyRotation(); await entered.promise;
  const { drained } = await assertDraining(f.connection);
  finish.resolve(); await rotating; await drained;
  assert.equal(f.internals.mode, 'authenticate'); assert.equal(f.closes.length, 0);
  await assert.rejects(f.connection.requestKeyRotation(), /not authorized/);
});

test('drain waits for periodic capacity I/O and suppresses a heartbeat after stop', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const entered = barrier(), finish = barrier(); let observations = 0;
  const f = fixture({ capacity: async () => {
    if (++observations > 1) { entered.resolve(); await finish.promise; }
    return capacity;
  } });
  await f.deliver(f.challenge); await f.deliver(f.grant);
  assert.equal(f.frames.filter(frame => frame.kind === 'machine.heartbeat').length, 1);
  t.mock.timers.tick(15_000); await entered.promise;
  const { drained } = await assertDraining(f.connection);
  finish.resolve(); await drained;
  assert.equal(f.frames.filter(frame => frame.kind === 'machine.heartbeat').length, 1);
  t.mock.timers.tick(60_000); assert.equal(observations, 2);
});

test('accepted uncertain operations drain once and queued callbacks never execute after stop', async () => {
  const entered = barrier(), finish = barrier(); let effects = 0;
  const f = fixture({ operation: async () => { effects++; entered.resolve(); await finish.promise; return { state: 'outcome_unknown' }; } });
  await f.deliver(f.challenge); await f.deliver(f.grant);
  const operation: Extract<MachineChannelServerFrame, { kind: 'operation.dispatch' }> = { version: 3, commitId: null, connection: f.grant.connection, id: randomUUID(), kind: 'operation.dispatch', credentialEpoch: 1,
    operation: observedOperation(f.assignment, 'workspace.observe') };
  const accepted = f.deliver(operation); await entered.promise;
  const queued = f.deliver({ ...operation, id: randomUUID() });
  const { drained } = await assertDraining(f.connection);
  finish.resolve(); await drained; await accepted; await queued;
  assert.equal(effects, 1);
  assert.equal(f.frames.filter(frame => frame.kind === 'operation.observed').length, 0);
});

test('queued dispatch checks the original grant again after an earlier operation settles', async t => {
  const entered = barrier();
  const finish = barrier();
  let effects = 0;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);

  const f = fixture({ operation: async () => {
    effects++;
    entered.resolve();
    await finish.promise;
    return { state: 'running' };
  } });
  const dispatch = (): Extract<MachineChannelServerFrame, { kind: 'operation.dispatch' }> => ({
    version: 3, commitId: null, connection: f.grant.connection, id: randomUUID(), kind: 'operation.dispatch', credentialEpoch: 1,
    operation: observedOperation(f.assignment, 'workspace.observe'),
  });

  await f.deliver(f.challenge);
  await f.deliver(f.grant);
  const accepted = f.deliver(dispatch());
  await entered.promise;
  const queued = f.deliver(dispatch());
  now = Date.parse(f.grant.expiresAt);
  await assert.rejects(f.connection.requestKeyRotation(), /not authorized/);

  finish.resolve();
  await Promise.all([accepted, queued]);

  assert.equal(effects, 1);
  assert.equal(f.frames.filter(frame => frame.kind === 'operation.observed').length, 0);
  assert.deepEqual(f.closes, [1008]);
  await f.connection.stopAndDrain();
});

test('authorization callback rejection keeps validation failure and still permits drain', async () => {
  const f = fixture({ onAuthorized: async () => { throw new Error('Callback refused'); } });
  await f.deliver(f.challenge); await f.deliver(f.grant);
  assert.deepEqual(f.closes, [1008]); assert(!f.states.includes('authorized'));
  await f.connection.stopAndDrain();
});

test('drain waits for startup reads without initiating a connection after stop', async () => {
  const entered = barrier(), finish = barrier();
  const f = fixture(); f.internals.stopped = true;
  f.state.read = async () => { entered.resolve(); await finish.promise; return JSON.stringify(f.assignment); };
  const starting = f.connection.start(); await entered.promise;
  const { drained } = await assertDraining(f.connection);
  finish.resolve(); await starting; await drained;
  assert(!f.states.includes('connecting'));
});

test('drain waits for challenge proof reads and sends no proof after stop', async () => {
  const entered = barrier(), finish = barrier();
  const f = fixture(); f.internals.mode = 'pending-auth';
  f.identity.pendingRotation = async () => { entered.resolve(); await finish.promise; return f.identity; };
  const proving = f.deliver(f.challenge); await entered.promise;
  const { drained } = await assertDraining(f.connection);
  finish.resolve(); await proving; await drained;
  assert.equal(f.frames.length, 0);
});

test('a closing socket cannot finish an authorization callback before the close event arrives', async () => {
  const entered = barrier(), finish = barrier();
  const f = fixture({ onAuthorized: async () => { entered.resolve(); await finish.promise; } });
  await f.deliver(f.challenge);
  const authorizing = f.deliver(f.grant); await entered.promise;
  f.internals.closeSocket(f.socket, 1000, 'Renew management connection');
  finish.resolve(); await authorizing;
  assert(!f.states.includes('authorized')); assert.equal(f.frames.length, 1);
  await f.connection.stopAndDrain();
});

test('capacity observed on an old socket is never sent after a replacement connection', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const entered = barrier(), finish = barrier(); let calls = 0;
  const f = fixture({ capacity: async () => {
    if (++calls > 1) { entered.resolve(); await finish.promise; }
    return capacity;
  } });
  await f.deliver(f.challenge); await f.deliver(f.grant);
  t.mock.timers.tick(15_000); await entered.promise;
  f.internals.socket = { ...f.socket } as WebSocket;
  finish.resolve(); await f.connection.stopAndDrain();
  assert.equal(f.frames.filter(frame => frame.kind === 'machine.heartbeat').length, 1);
});

test('rotation failure reaches its caller while concurrent drain waits for settlement', async () => {
  const entered = barrier(), finish = barrier();
  const f = fixture(); await f.deliver(f.challenge); await f.deliver(f.grant);
  f.identity.prepareRotation = async () => { entered.resolve(); await finish.promise; throw new Error('Rotation refused'); };
  const rotating = assert.rejects(f.connection.requestKeyRotation(), /Rotation refused/); await entered.promise;
  const { drained } = await assertDraining(f.connection);
  finish.resolve(); await rotating; await drained;
  assert.equal(f.closes.length, 0);
});

test('a grant expiring inside the authorization callback cannot install a session or timers', async t => {
  const entered = barrier(), finish = barrier();
  const f = fixture({ onAuthorized: async () => { entered.resolve(); await finish.promise; } });
  let now = Date.now(); t.mock.method(Date, 'now', () => now);
  await f.deliver(f.challenge);
  const authorizing = f.deliver(f.grant); await entered.promise;
  now = Date.parse(f.grant.expiresAt);
  finish.resolve(); await authorizing;
  assert.deepEqual(f.closes, [1008]); assert(!f.states.includes('authorized'));
  assert.equal(f.internals.refresh, undefined); assert.equal(f.internals.heartbeat, undefined);
  assert.equal(f.frames.filter(frame => frame.kind === 'machine.heartbeat').length, 0);
  await assert.rejects(f.connection.requestKeyRotation(), /not authorized/);
  await f.connection.stopAndDrain();
});

test('a grant expiring during assignment persistence cannot start its authorization callback', async t => {
  const entered = barrier(), finish = barrier(); let callbacks = 0;
  const f = fixture({ onAuthorized: async () => { callbacks++; } });
  let now = Date.now(); t.mock.method(Date, 'now', () => now);
  f.state.replace = async () => { entered.resolve(); await finish.promise; };
  await f.deliver(f.challenge);
  const authorizing = f.deliver(f.grant); await entered.promise;
  now = Date.parse(f.grant.expiresAt);
  finish.resolve(); await authorizing;
  assert.deepEqual(f.closes, [1008]); assert.equal(callbacks, 0); assert(!f.states.includes('authorized'));
  await f.connection.stopAndDrain();
});

for (const interruption of ['stop', 'replacement', 'expiry'] as const) {
  test(`durable rotation completion survives ${interruption} without authorizing the abandoned session`, async t => {
    const entered = barrier(), finish = barrier(); let callbacks = 0, committed: string | undefined;
    const f = fixture({ onAuthorized: async () => { callbacks++; } });
    let now = Date.now(); t.mock.method(Date, 'now', () => now);
    const replacement = { machineId: f.identity.machineId, publicKey: 'r'.repeat(43), proof: () => 's'.repeat(86),
      pendingRotation: async () => undefined } as unknown as MachineIdentity;
    f.identity.pendingRotation = async () => replacement;
    f.identity.commitRotation = async identity => {
      entered.resolve(); await finish.promise; committed = identity.publicKey;
      f.identity.pendingRotation = async () => undefined;
    };
    f.internals.mode = 'pending-auth';
    await f.deliver(f.challenge);
    const authorizing = f.deliver(f.grant); await entered.promise;
    let drained: Promise<void> | undefined;
    if (interruption === 'stop') ({ drained } = await assertDraining(f.connection));
    if (interruption === 'replacement') f.internals.socket = { ...f.socket } as WebSocket;
    if (interruption === 'expiry') now = Date.parse(f.grant.expiresAt);
    finish.resolve(); await authorizing; await drained;
    assert.equal(committed, replacement.publicKey);
    assert.equal(callbacks, 0); assert(!f.states.includes('authorized'));
    assert.equal(f.internals.refresh, undefined); assert.equal(f.internals.heartbeat, undefined);
    // Restart through the public API with an in-memory socket adapter; no network.
    await f.connection.stopAndDrain();
    t.mock.method(f.internals, 'connect', () => {
      f.internals.socket = { ...f.socket } as WebSocket;
      f.internals.phase = 'waiting-challenge';
    });
    await f.connection.start();
    await f.internals.queueMessage(f.internals.socket!, JSON.stringify({ ...f.challenge, id: randomUUID() }), Promise.resolve());
    const proof = f.frames.at(-1)!;
    assert.equal(proof.kind, 'machine.authenticate');
    assert.equal(proof.publicKey, replacement.publicKey);
    await f.connection.stopAndDrain();
  });
}

function reconnectFixture(t: TestContext) {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const f = fixture({ reconnectMinMs: 1, reconnectMaxMs: 1 });
  f.connection.stop();
  const sockets: Array<{ socket: WebSocket; frames: Record<string, unknown>[]; receive(message: MachineChannelServerFrame): void }> = [];
  let prepared = false, commits = 0;
  const replacement = { machineId: f.identity.machineId, publicKey: 'r'.repeat(43), proof: () => 's'.repeat(86),
    pendingRotation: async () => undefined } as unknown as MachineIdentity;
  f.identity.pendingRotation = async () => prepared ? replacement : undefined;
  f.identity.prepareRotation = async () => { prepared = true; return replacement; };
  f.identity.rotationProofs = async () => ({ replacement, signature: 'b'.repeat(86), newSignature: 's'.repeat(86) });
  f.identity.commitRotation = async () => { commits++; prepared = false; };
  t.mock.method(f.internals, 'createSocket', () => {
    const events = new EventEmitter(), frames: Record<string, unknown>[] = [];
    const socket = Object.assign(events, { protocol: MACHINE_MANAGEMENT_SUBPROTOCOL, readyState: WebSocket.OPEN,
      send: (text: string) => frames.push(JSON.parse(text)), close: () => { events.emit('close'); },
      terminate: () => { events.emit('close'); } }) as unknown as WebSocket;
    sockets.push({ socket, frames, receive: message => { events.emit('message', Buffer.from(JSON.stringify(message)), false); } });
    return socket;
  });
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  const reconnect = async () => { t.mock.timers.tick(1); await flush(); return sockets.at(-1)!; };
  const beginRotation = async () => {
    await f.connection.start();
    sockets[0].receive(f.challenge); await flush();
    sockets[0].receive(f.grant); await flush();
    await f.connection.requestKeyRotation();
    const rotating = await reconnect();
    rotating.receive({ ...f.challenge, id: randomUUID() }); await flush();
    assert.equal(rotating.frames.at(-1)?.kind, 'machine.rotate');
    return rotating;
  };

  return { ...f, replacement, sockets, flush, reconnect, beginRotation, commits: () => commits };
}

test('public reconnect authenticates the prepared key after a sent rotation loses its grant', async t => {
  const f = reconnectFixture(t), rotating = await f.beginRotation();
  rotating.socket.close();
  const recovered = await f.reconnect(); recovered.receive({ ...f.challenge, id: randomUUID() }); await f.flush();
  assert.equal(recovered.frames.at(-1)?.kind, 'machine.authenticate');
  assert.equal(recovered.frames.at(-1)?.publicKey, f.replacement.publicKey);
  recovered.receive({ ...f.grant, id: randomUUID(), credentialEpoch: 2 }); await f.flush();
  assert.equal(f.commits(), 1); assert(!f.states.includes('unauthorized'));
  assert.equal(f.states.filter(value => value === 'authorized').length, 2);
  await f.connection.stopAndDrain();
});

for (const phase of ['read', 'write', 'commit'] as const) {
  test(`public reconnect survives a rotated grant lost during assignment ${phase} and preserves proof identity`, async t => {
    const entered = barrier(), finish = barrier();
    const f = reconnectFixture(t), rotating = await f.beginRotation();
    if (phase === 'read') {
      const read = f.state.read.bind(f.state); let first = true;
      f.state.read = async (...args) => { if (first) { first = false; entered.resolve(); await finish.promise; } return read(...args); };
    } else if (phase === 'write') {
      const replace = f.state.replace.bind(f.state); let first = true;
      f.state.replace = async (...args) => { if (first) { first = false; entered.resolve(); await finish.promise; } return replace(...args); };
    } else {
      const commit = f.identity.commitRotation.bind(f.identity);
      f.identity.commitRotation = async replacement => { entered.resolve(); await finish.promise; await commit(replacement); };
    }
    rotating.receive({ ...f.grant, id: randomUUID(), credentialEpoch: 2 }); await entered.promise;
    rotating.socket.close();
    const recovered = await f.reconnect(); recovered.receive({ ...f.challenge, id: randomUUID() }); await f.flush();
    const proof = recovered.frames.at(-1)!;
    assert.equal(proof.kind, 'machine.authenticate'); assert.equal(proof.publicKey, f.replacement.publicKey);
    assert.equal(proof.signature, 's'.repeat(86));
    finish.resolve(); await f.flush();
    assert.equal(f.states.filter(value => value === 'authorized').length, 1);
    recovered.receive({ ...f.grant, id: randomUUID(), credentialEpoch: 3 }); await f.flush();
    assert.equal(f.commits(), 1); assert(!f.states.includes('unauthorized'));
    assert.equal(f.states.filter(value => value === 'authorized').length, 2);
    await f.connection.stopAndDrain();
  });
}

test('prepared-key rejection permits one old-key rotation fallback and explicit rejection still stops', async t => {
  const f = reconnectFixture(t), rotating = await f.beginRotation();
  rotating.socket.close();
  const prepared = await f.reconnect(); prepared.receive({ ...f.challenge, id: randomUUID() }); await f.flush();
  assert.equal(prepared.frames.at(-1)?.publicKey, f.replacement.publicKey);
  prepared.receive({ version: 3, id: randomUUID(), kind: 'machine.rejected', code: 'unauthorized' }); await f.flush();
  const fallback = await f.reconnect(); fallback.receive({ ...f.challenge, id: randomUUID() }); await f.flush();
  assert.equal(fallback.frames.at(-1)?.kind, 'machine.rotate');
  assert.equal(fallback.frames.at(-1)?.publicKey, f.identity.publicKey);
  fallback.receive({ version: 3, id: randomUUID(), kind: 'machine.rejected', code: 'unauthorized' }); await f.flush();
  assert(f.states.includes('unauthorized'));
  const count = f.sockets.length; t.mock.timers.tick(1000); await f.flush(); assert.equal(f.sockets.length, count);
  await f.connection.stopAndDrain();
});

test('a completed rotation clears uncertainty before a subsequent explicit rotation request', async t => {
  const f = reconnectFixture(t), rotating = await f.beginRotation();
  rotating.receive({ ...f.grant, id: randomUUID(), credentialEpoch: 2 }); await f.flush();
  const next = { machineId: f.identity.machineId, publicKey: 't'.repeat(43), proof: () => 'u'.repeat(86) } as unknown as MachineIdentity;
  f.replacement.prepareRotation = async () => next;
  f.replacement.rotationProofs = async () => ({ replacement: next, signature: 's'.repeat(86), newSignature: 'u'.repeat(86) });
  await f.connection.requestKeyRotation();
  const again = await f.reconnect(); again.receive({ ...f.challenge, id: randomUUID() }); await f.flush();
  assert.equal(again.frames.at(-1)?.kind, 'machine.rotate');
  assert.equal(again.frames.at(-1)?.publicKey, f.replacement.publicKey);
  assert.equal(again.frames.at(-1)?.newPublicKey, next.publicKey);
  await f.connection.stopAndDrain();
});


function closedReport(assignment: MachineAssignment) {
  return { version: 1 as const, assignment, policy: { id: randomUUID(), revision: 1, digest: 'a'.repeat(64), configDigest: 'b'.repeat(64) },
    total: { cpuMillis: 2000, memoryBytes: 1073741824 }, netFree: { cpuMillis: 1000, memoryBytes: 536870912 },
    inventoryWatermark: 'c'.repeat(64), phase: 'pending-reconciliation' as const, admission: 'closed-prerequisites' as const };
}
test('actual connection sends protected closed report with current credential instead of a legacy readiness heartbeat', async () => {
  let legacy = 0;
  const f = fixture({ capacity: async () => { legacy++; return capacity; }, closedCapacityReport: async assignment => closedReport(assignment) });
  try {
    await f.deliver(f.challenge); await f.deliver(f.grant);
    const reports = f.frames.filter(frame => frame.kind === 'machine.capacity-report'); assert.equal(reports.length, 1);
    assert.equal(reports[0].version, 3); assert.equal(reports[0].credential, f.grant.credential);
    assert.equal(f.frames.filter(frame => frame.kind === 'machine.heartbeat').length, 0); assert.equal(legacy, 0);
  } finally { await f.connection.stopAndDrain(); }
});
test('absent protected policy preserves actual legacy heartbeat behavior', async () => {
  const f = fixture({ closedCapacityReport: async () => undefined });
  try {
    await f.deliver(f.challenge); await f.deliver(f.grant); assert.equal(f.frames.filter(frame => frame.kind === 'machine.heartbeat').length, 1);
    const heartbeat = f.frames.find(frame => frame.kind === 'machine.heartbeat'); assert(heartbeat);
    assert.equal(heartbeat.availableCpuMillis, capacity.availableCpuMillis); assert.equal(heartbeat.storageReady, true);
    assert.equal(f.frames.filter(frame => frame.kind === 'machine.capacity-report').length, 0);
  }
  finally { await f.connection.stopAndDrain(); }
});
test('drain waits for protected report read and suppresses its post-stop publication', async () => {
  const entered = barrier(), finish = barrier();
  const f = fixture({ closedCapacityReport: async assignment => { entered.resolve(); await finish.promise; return closedReport(assignment); } });
  await f.deliver(f.challenge); const authorizing = f.deliver(f.grant); await entered.promise;
  const { drained } = await assertDraining(f.connection); finish.resolve(); await drained; await authorizing;
  assert.equal(f.frames.filter(frame => frame.kind === 'machine.capacity-report').length, 0);
  assert.equal(f.frames.filter(frame => frame.kind === 'machine.heartbeat').length, 0);
});
test('protected report cannot substitute a different assignment', async () => {
  const f = fixture({ closedCapacityReport: async assignment => closedReport({ ...assignment, machineId: randomUUID() }) });
  try { await f.deliver(f.challenge); await f.deliver(f.grant); assert.equal(f.frames.filter(frame => frame.kind === 'machine.capacity-report').length, 0); assert(f.closes.includes(1008)); }
  finally { await f.connection.stopAndDrain(); }
});
test('protected report refusal advertises only unavailable capacity and preserves authenticated reconciliation', async () => {
  let legacy = 0; const actions: string[] = [];
  const f = fixture({ closedCapacityReport: async () => { throw new Error('protected policy refused'); }, capacity: async () => { legacy++; return capacity; },
    operation: async operation => { actions.push(operation.kind); return { state: operation.kind === 'workspace.delete' ? 'deleted' : operation.kind === 'workspace.stop' ? 'stopped' : 'outcome_unknown' }; } });
  try {
    await f.deliver(f.challenge); await f.deliver(f.grant); assert.equal(legacy, 0); assert.equal(f.closes.length, 0);
    const heartbeat = f.frames.find(frame => frame.kind === 'machine.heartbeat'); assert(heartbeat);
    assert.equal(heartbeat.availableCpuMillis, 0); assert.equal(heartbeat.availableMemoryBytes, 0); assert.equal(heartbeat.storageReady, false);
    for (const kind of ['workspace.observe', 'workspace.stop', 'workspace.delete'] as const) {
      await f.deliver({ version: 3, commitId: null, connection: f.grant.connection, id: randomUUID(), kind: 'operation.dispatch', credentialEpoch: 1,
        operation: observedOperation(f.assignment, kind) });
    }
    assert.deepEqual(actions, ['workspace.observe', 'workspace.stop', 'workspace.delete']);
    assert.equal(f.frames.filter(frame => frame.kind === 'operation.observed').length, 3); assert.equal(f.closes.length, 0);
  } finally { await f.connection.stopAndDrain(); }
});


async function assertFailedComposition(t: TestContext, failure: 'gate' | 'disk' | 'policy') {
  const gate = new MachineOperationGate(new ReportStateDirectory('/synthetic-not-created-report-port'), {
    async assertAbsent() { if (failure === 'gate') throw new Error('gate refused'); },
  });
  t.mock.method(MachineHostFileLock, 'acquire', async () => ({ async release() {} }) as MachineHostFileLock);
  let legacy = 0;
  const work = machineAgentWork(gate, { async verify() {
    if (failure === 'disk') throw new Error('disk refused');
    return { mountpoint: '/synthetic', filesystemUuid: randomUUID(), mountId: 1, device: '8:1', availableBytes: 1n, observedAt: new Date().toISOString() };
  } }, { async available() { legacy++; return { cpuMillis: 1000, memoryBytes: 134217728 }; },
    async execute() { return { state: 'outcome_unknown', code: 'ok' }; }, async closedCapacityReport() { throw new Error('policy refused'); } });
  const f = fixture({ ...work, operation: async () => ({ state: 'stopped' }) });
  try {
    await f.deliver(f.challenge); await f.deliver(f.grant); assert.equal(legacy, 0); assert.equal(f.closes.length, 0);
    const heartbeat = f.frames.find(frame => frame.kind === 'machine.heartbeat'); assert(heartbeat);
    assert.equal(heartbeat.availableCpuMillis, 0); assert.equal(heartbeat.availableMemoryBytes, 0); assert.equal(heartbeat.storageReady, false);
    await f.deliver({ version: 3, commitId: null, connection: f.grant.connection, id: randomUUID(), kind: 'operation.dispatch', credentialEpoch: 1,
      operation: observedOperation(f.assignment, 'workspace.stop') });
    assert.equal(f.frames.filter(frame => frame.kind === 'operation.observed').length, 1);
  } finally { await f.connection.stopAndDrain(); }
}
test('actual gated report callback failure preserves management and not-ready capacity', async t => assertFailedComposition(t, 'gate'));
test('actual disk report callback failure preserves management and not-ready capacity', async t => assertFailedComposition(t, 'disk'));
test('actual policy callback failure preserves management and not-ready capacity', async t => assertFailedComposition(t, 'policy'));

function observedOperation(assignment: MachineAssignment, kind: 'workspace.observe' | 'workspace.stop' | 'workspace.delete'): MachineOperation {
  const data = { version: 1 as const, id: randomUUID(), kind,
    binding: { ...assignment, workspaceId: randomUUID(), workspaceGeneration: 1 } };
  return { ...data, requestDigest: operationDigest(data) };
}

test('a dispatch for an earlier connection cannot execute on the replacement', async () => {
  let effects = 0;
  const f = fixture({ operation: async () => { effects++; return { state: 'stopped' }; } });
  try {
    await f.deliver(f.challenge);
    await f.deliver(f.grant);
    await f.deliver({
      version: 3, id: randomUUID(), kind: 'operation.dispatch', credentialEpoch: f.grant.credentialEpoch,
      connection: { ...f.grant.connection, connectionId: randomUUID() }, commitId: null,
      operation: observedOperation(f.assignment, 'workspace.stop'),
    });
    assert.deepEqual(f.closes, [1008]);
    assert.equal(effects, 0);
  } finally {
    await f.connection.stopAndDrain();
  }
});

function pendingDispatch(f: ReturnType<typeof fixture>): Extract<MachineChannelServerFrame, { kind: 'machine.capacity-policy.pending' }> {
  const policy = { version: 1 as const, id: randomUUID(), revision: 1, assignment: f.assignment, configDigest: 'a'.repeat(64),
    total: { cpuMillis: 2000, memoryBytes: 1073741824 }, placement: { profileId: 'fixture', profileRevision: 'one' }, approvedSpecDigest: 'b'.repeat(64) };
  return { version: 3, connection: f.grant.connection, id: randomUUID(), kind: 'machine.capacity-policy.pending', credentialEpoch: f.grant.credentialEpoch,
    handoff: { version: 1, registrationId: policy.id, policy, policyDigest: machineCapacityPolicyDigest(policy) } };
}
test('a slow heartbeat never overlaps or advertises free capacity after a pending policy arrives', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const entered = barrier();
  const finish = barrier();
  let samples = 0;
  const f = fixture({
    pendingCapacityPolicyHandoff: true,
    installPendingCapacity: async handoff => pendingMachineCapacityReceipt(handoff),
    capacity: async () => {
      if (++samples === 2) {
        entered.resolve();
        await finish.promise;
      }
      return capacity;
    },
  });

  try {
    await f.deliver(f.challenge);
    await f.deliver(f.grant);
    t.mock.timers.tick(15_000);
    await entered.promise;
    t.mock.timers.tick(15_000);
    await f.deliver(pendingDispatch(f));
    finish.resolve();
    await new Promise<void>(resolve => setImmediate(resolve));

    assert.equal(samples, 2);
    assert.deepEqual(f.frames.filter(frame => frame.kind === 'machine.heartbeat').map(frame => frame.storageReady), [true, false]);
  } finally {
    finish.resolve();
    await f.connection.stopAndDrain();
  }
});

test('authenticated pending handoff emits no acknowledgement until the actual callback durability promise settles', async () => {
  const entered = barrier(), durable = barrier();
  const f = fixture({ pendingCapacityPolicyHandoff: true, installPendingCapacity: async handoff => { entered.resolve(); await durable.promise; return pendingMachineCapacityReceipt(handoff); } });
  try {
    await f.deliver(f.challenge); await f.deliver(f.grant); const message = pendingDispatch(f), accepted = f.deliver(message);
    await entered.promise; assert.equal(f.frames.filter(x => x.kind === 'machine.capacity-policy.installed').length, 0);
    durable.resolve(); await accepted;
    const ack = f.frames.find(x => x.kind === 'machine.capacity-policy.installed'); assert.equal(ack?.requestId, message.id);
  } finally { durable.resolve(); await f.connection.stopAndDrain(); }
});
test('pending callback failure advertises unavailable without acknowledgement or closing the management channel', async () => {
  const f = fixture({ pendingCapacityPolicyHandoff: true, installPendingCapacity: async () => { throw new Error('synthetic durable failure'); } });
  try {
    await f.deliver(f.challenge); await f.deliver(f.grant); await f.deliver(pendingDispatch(f));
    assert.equal(f.frames.filter(x => x.kind === 'machine.capacity-policy.installed').length, 0);
    const heartbeat = f.frames.at(-1); assert.equal(heartbeat?.kind, 'machine.heartbeat'); assert.equal(heartbeat?.storageReady, false);
    assert.equal(heartbeat?.availableCpuMillis, 0); assert.equal(heartbeat?.availableMemoryBytes, 0); assert.deepEqual(f.closes, []);
  } finally { await f.connection.stopAndDrain(); }
});
test('foreign pending assignment and stale credential epoch refuse before invoking the policy owner', async () => {
  let calls = 0; const f = fixture({ pendingCapacityPolicyHandoff: true, installPendingCapacity: async handoff => { calls++; return pendingMachineCapacityReceipt(handoff); } });
  try {
    await f.deliver(f.challenge); await f.deliver(f.grant); const message = pendingDispatch(f);
    await f.deliver({ ...message, credentialEpoch: message.credentialEpoch + 1 });
    assert.equal(calls, 0); assert(f.closes.includes(1008));
  } finally { await f.connection.stopAndDrain(); }
  const second = fixture({ pendingCapacityPolicyHandoff: true, installPendingCapacity: async handoff => { calls++; return pendingMachineCapacityReceipt(handoff); } });
  try {
    await second.deliver(second.challenge); await second.deliver(second.grant); const value = pendingDispatch(second);
    const policy = { ...value.handoff.policy, assignment: { ...second.assignment, computerId: randomUUID() } };
    await second.deliver({ ...value, handoff: { ...value.handoff, policy, policyDigest: machineCapacityPolicyDigest(policy) } });
    assert.equal(calls, 0); assert(second.closes.includes(1008));
  } finally { await second.connection.stopAndDrain(); }
});
test('replaced socket during accepted pending persistence cannot acknowledge through the replacement socket', async () => {
  const entered = barrier(), durable = barrier();
  const f = fixture({ pendingCapacityPolicyHandoff: true, installPendingCapacity: async handoff => { entered.resolve(); await durable.promise; return pendingMachineCapacityReceipt(handoff); } });
  try {
    await f.deliver(f.challenge); await f.deliver(f.grant); const accepted = f.deliver(pendingDispatch(f)); await entered.promise;
    f.internals.socket = { ...f.socket } as WebSocket; durable.resolve(); await accepted;
    assert.equal(f.frames.filter(x => x.kind === 'machine.capacity-policy.installed').length, 0);
  } finally { durable.resolve(); await f.connection.stopAndDrain(); }
});

test('a valid pending offer closes legacy ensure even after failed persistence while stop remains authenticated and available', async () => {
  let operations = 0;
  const f = fixture({ pendingCapacityPolicyHandoff: true, installPendingCapacity: async () => { throw new Error('synthetic gate busy'); },
    operation: async operation => { operations++; return { state: operation.kind === 'workspace.stop' ? 'stopped' : 'running' }; } });
  try {
    await f.deliver(f.challenge); await f.deliver(f.grant); await f.deliver(pendingDispatch(f));
    const binding = { ...f.assignment, workspaceId: randomUUID(), workspaceGeneration: 1 };
    const ensure = { version: 1 as const, id: randomUUID(), kind: 'workspace.ensure' as const, binding,
      spec: { supervisorImage: 'sha256:' + 'a'.repeat(64), workloadImage: 'sha256:' + 'b'.repeat(64), gui: false, cpuMillis: 1000, memoryBytes: 536870912 } };
    await f.deliver({ version: 3, commitId: null, connection: f.grant.connection, id: randomUUID(), kind: 'operation.dispatch', credentialEpoch: 1,
      operation: { ...ensure, requestDigest: operationDigest(ensure) } });
    assert.equal(operations, 0); assert.equal(f.frames.at(-1)?.state, 'rejected'); assert.equal(f.frames.at(-1)?.code, 'capacity_unavailable');
    const stop = { version: 1 as const, id: randomUUID(), kind: 'workspace.stop' as const, binding };
    await f.deliver({ version: 3, commitId: null, connection: f.grant.connection, id: randomUUID(), kind: 'operation.dispatch', credentialEpoch: 1,
      operation: { ...stop, requestDigest: operationDigest(stop) } });
    assert.equal(operations, 1); assert.equal(f.frames.at(-1)?.state, 'stopped'); assert.deepEqual(f.closes, []);
  } finally { await f.connection.stopAndDrain(); }
});
