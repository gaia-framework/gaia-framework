import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_MACHINE_FRAME_BYTES } from './messages.js';
import { parseAgentFrame, parseServerFrame } from '../test-fixtures/previousSessionFrames.js';
import { parseMachineManagementAgentFrame, parseMachineManagementServerFrame } from '../test-fixtures/previousManagementFrames.js';
import { machineCapacityPolicyDigest, machineProof, operationDigest } from './signing.js';
import { MACHINE_NATIVE_SUBPROTOCOL, type MachineChannelHandoverBinding } from './machineChannelFields.js';
import {
  assertMachineChannelDispatchSession, parseMachineChannelAgentFrame, parseMachineChannelInitialChallenge,
  parseMachineChannelServerFrame, type MachineChannelOperationDispatch, type MachineChannelSessionAuthority
} from './machineChannelFrames.js';
import { MachineChannelInitialAssociateFrameSchema, MachineChannelInitialAssociatedFrameSchema, initialHostedAssociationRequestDigest } from './machineChannelFrames.js';

const ids = {
  machine: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', computer: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  old: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', candidate: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  handover: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', barrier: '11111111-1111-4111-8111-111111111111',
  drain: '22222222-2222-4222-8222-222222222222', commit: '33333333-3333-4333-8333-333333333333',
  message: '44444444-4444-4444-8444-444444444444', workspace: '55555555-5555-4555-8555-555555555555'
};
const assignment = { machineId: ids.machine, userId: 'owner', computerId: ids.computer, assignmentGeneration: 1 };
const binding: MachineChannelHandoverBinding = {
  handoverId: ids.handover, assignment, credentialEpoch: 2,
  predecessor: { machineId: ids.machine, connectionId: ids.old, generation: 7 },
  candidate: { machineId: ids.machine, connectionId: ids.candidate, generation: 8 }
};
const credential = 'SYNTHETIC_CREDENTIAL_NOT_USABLE_00000000000000';
const common = { credential, connection: binding.candidate, assignment, credentialEpoch: 2 };
const date = '2030-01-01T00:00:30.000Z', committedAt = '2030-01-01T00:00:22.500Z';
const proof = { machineId: ids.machine, publicKey: 'A'.repeat(43), nonce: 'a'.repeat(64), signature: 'A'.repeat(86) };
const observation = { kind: 'legacy-net-free', availableCpuMillis: 1000, availableMemoryBytes: 536870912, storageReady: true };
const report = {
  version: 1, assignment, policy: { id: ids.handover, revision: 1, digest: 'a'.repeat(64), configDigest: 'b'.repeat(64) },
  total: { cpuMillis: 2000, memoryBytes: 1073741824 }, netFree: { cpuMillis: 1000, memoryBytes: 536870912 },
  inventoryWatermark: 'c'.repeat(64), phase: 'pending-reconciliation', admission: 'closed-prerequisites'
};
const policy = {
  version: 1 as const, id: ids.handover, revision: 1, assignment, configDigest: 'b'.repeat(64),
  total: report.total, placement: { profileId: 'fixture', profileRevision: 'one' }, approvedSpecDigest: 'c'.repeat(64)
};
const handoff = { version: 1, registrationId: ids.handover, policy, policyDigest: machineCapacityPolicyDigest(policy) };
function frame(kind: string, fields: object) { return { version: 3, id: ids.message, kind, ...fields }; }

function challenge() {
  return frame('machine.challenge', {
    nonce: 'a'.repeat(64), expiresAt: date,
    serverAudience: 'wss://control.example/workspace-machines/connect', connectionId: ids.candidate
  });
}

function dispatch(): MachineChannelOperationDispatch {
  const request = {
    version: 1 as const, id: ids.message, kind: 'workspace.observe' as const,
    binding: { ...assignment, workspaceId: ids.workspace, workspaceGeneration: 1 }
  };
  return {
    version: 3, id: ids.message, kind: 'operation.dispatch', connection: binding.candidate, credentialEpoch: 2, commitId: ids.commit,
    operation: { ...request, requestDigest: operationDigest(request) }
  };
}

// N01: old exported validators/transcripts remain authoritative for the old bytes.
test('the package entry point parses only the current session format', async () => {
  const api = await import('../../index.js');
  const current = challenge();
  assert.equal(api.MACHINE_PROTOCOL_VERSION, current.version);
  assert.deepEqual(api.parseServerFrame(JSON.stringify(current)), current);
  assert.throws(() => api.parseServerFrame(JSON.stringify({ ...current, version: 1 })));
});

test('N01 preserves exact legacy heartbeat bytes, old strict unions and v1 proof transcript', () => {
  const heartbeat = {
    version: 1, id: ids.message, kind: 'machine.heartbeat', assignment, credential,
    availableCpuMillis: 1000, availableMemoryBytes: 536870912, storageReady: true
  };
  const text = JSON.stringify(heartbeat);
  assert.equal(JSON.stringify(parseAgentFrame(text)), text);
  assert.equal(JSON.stringify(parseMachineManagementAgentFrame(text)), text);
  const legacyReport = { version: 2, id: ids.message, kind: 'machine.capacity-report', credential, report };
  assert.deepEqual(parseMachineManagementAgentFrame(JSON.stringify(legacyReport)), legacyReport);
  assert.throws(() => parseAgentFrame(JSON.stringify(legacyReport)));
  const original = machineProof({ purpose: 'authenticate', audience: 'wss://control.example/machines', nonce: 'a'.repeat(64), machineId: ids.machine, publicKey: 'A'.repeat(43) });
  assert.equal(original.toString('utf8'), '{"version":1,"purpose":"authenticate","audience":"wss://control.example/machines","nonce":"'
    + 'a'.repeat(64) + '","machineId":"' + ids.machine + '","publicKey":"' + 'A'.repeat(43) + '","newPublicKey":null,"enrollmentTokenHash":null}');
  for (const parse of [parseAgentFrame, parseMachineManagementAgentFrame]) assert.throws(() => parse(JSON.stringify(frame('machine.renew.ready', { ...binding, credential }))));
  for (const parse of [parseServerFrame, parseMachineManagementServerFrame]) assert.throws(() => parse(JSON.stringify(challenge())));
  const rawProofId = ids.machine.toUpperCase();
  const sole = parseMachineChannelAgentFrame(JSON.stringify(frame('machine.authenticate', { ...proof, machineId: rawProofId })));
  assert.equal(sole.kind, 'machine.authenticate');
  if (sole.kind !== 'machine.authenticate') throw new Error('Missing sole proof');
  assert.equal(sole.machineId, rawProofId); // The unchanged v1 proof transcript uses this exact spelling.
  assert.throws(() => parseMachineChannelAgentFrame(text));
  assert.throws(() => parseMachineChannelAgentFrame(JSON.stringify(legacyReport)));
});

test('N02 requires exact selected subprotocol and a real v3 first challenge, with no downgrade', () => {
  for (const selected of [undefined, '', 'gaia.machine.v1', 'gaia.machine.v3,gaia.machine.v1']) {
    assert.throws(() => parseMachineChannelInitialChallenge(selected, JSON.stringify(challenge())));
  }
  assert.equal(parseMachineChannelInitialChallenge(MACHINE_NATIVE_SUBPROTOCOL, JSON.stringify(challenge())).connectionId, ids.candidate);
  // An old ws server can echo an unknown offered protocol while emitting its v1 challenge.
  assert.throws(() => parseMachineChannelInitialChallenge(MACHINE_NATIVE_SUBPROTOCOL, JSON.stringify({ ...challenge(), version: 1 })));
  assert.throws(() => parseMachineChannelInitialChallenge(MACHINE_NATIVE_SUBPROTOCOL,
    JSON.stringify(frame('machine.authorized', { ...common, expiresAt: date }))));
});

test('N03 accepts every staged direction with complete fields and refuses direction confusion', () => {
  const agent = [frame('machine.authenticate', proof), frame('machine.enroll', { ...proof, enrollmentToken: credential, architecture: 'linux/amd64', agentVersion: 'fixture' }),
  frame('machine.rotate', { ...proof, newPublicKey: 'B'.repeat(43), newSignature: 'B'.repeat(86) }),
  frame('machine.heartbeat', { ...common, availableCpuMillis: 1000, availableMemoryBytes: 536870912, storageReady: true }),
  frame('machine.capacity-report', { ...common, report }), frame('machine.capacity-policy.request', common),
  frame('machine.capacity-policy.installed', {
    ...common, requestId: ids.message, receipt: {
      registrationId: ids.handover,
      policyDigest: 'a'.repeat(64), configDigest: 'b'.repeat(64), assignment, phase: 'pending-unreconciled', admission: 'closed-prerequisites'
    }
  }),
  frame('operation.observed', { ...common, operationId: ids.message, requestDigest: 'a'.repeat(64), state: 'running', code: 'ok' }),
  frame('machine.renew.prepare', {
    handoverId: ids.handover, assignment, credentialEpoch: 2, predecessor: binding.predecessor,
    candidateConnectionId: ids.candidate, predecessorCredential: credential, ...proof
  }),
  frame('machine.renew.ready', { ...binding, credential }), frame('machine.renew.drained', { ...binding, credential, barrierId: ids.barrier }),
  frame('machine.renew.armed', { ...binding, credential, barrierId: ids.barrier, drainReceiptId: ids.drain, observationNonce: 'a'.repeat(64), observation }),
  frame('machine.renew.ack', { ...binding, credential, commitId: ids.commit }),
  frame('machine.renew.reconcile', { ...binding, credential, commitId: null })];
  for (const input of agent) {
    assert.deepEqual(parseMachineChannelAgentFrame(JSON.stringify(input)), input);
    assert.throws(() => parseMachineChannelServerFrame(JSON.stringify(input)));
  }
  const server = [challenge(), frame('machine.authorized', { ...common, expiresAt: date }), frame('machine.rejected', { code: 'unavailable' }), dispatch(),
  frame('machine.capacity-policy.pending', { connection: binding.candidate, credentialEpoch: 2, handoff }),
  frame('machine.renew.prepared', { ...binding, credential, expiresAt: date, prepareExpiresAt: '2030-01-01T00:00:25.000Z' }),
  frame('machine.renew.barrier', { ...binding, barrierId: ids.barrier }),
  frame('machine.renew.arm', { ...binding, barrierId: ids.barrier, drainReceiptId: ids.drain, observationNonce: 'a'.repeat(64), observationExpiresAt: date }),
  frame('machine.renew.promoted', { ...binding, barrierId: ids.barrier, commitId: ids.commit, committedAt, expiresAt: date }),
  frame('machine.renew.state', { ...binding, state: { phase: 'promoted', commitId: ids.commit, committedAt, expiresAt: date } }),
  frame('machine.renew.aborted', { ...binding, barrierId: null, abortId: ids.message })];
  for (const phase of ['prepared', 'quiescing', 'drained', 'armed']) {
    const pending = frame('machine.renew.state', { ...binding, state: { phase, prepareExpiresAt: date } });
    assert.deepEqual(parseMachineChannelServerFrame(JSON.stringify(pending)), pending);
  }
  for (const state of [{ phase: 'aborted', abortId: ids.message }, { phase: 'unavailable' }]) {
    const terminal = frame('machine.renew.state', { ...binding, state });
    assert.deepEqual(parseMachineChannelServerFrame(JSON.stringify(terminal)), terminal);
  }
  for (const input of server) {
    assert.deepEqual(parseMachineChannelServerFrame(JSON.stringify(input)), input);
    assert.throws(() => parseMachineChannelAgentFrame(JSON.stringify(input)));
  }
});

test('N03 rejects missing/malformed/foreign H and credential fields, unknown states and unsafe generations', () => {
  const ready = frame('machine.renew.ready', { ...binding, credential });
  for (const key of ['handoverId', 'assignment', 'credentialEpoch', 'predecessor', 'candidate', 'credential']) {
    const missing: Record<string, unknown> = { ...ready };
    delete missing[key];
    assert.throws(() => parseMachineChannelAgentFrame(JSON.stringify(missing)));
    assert.throws(() => parseMachineChannelAgentFrame(JSON.stringify({ ...ready, [key]: null })));
  }
  for (const change of [{ candidate: { ...binding.candidate, machineId: ids.computer } },
  { predecessor: { ...binding.predecessor, machineId: ids.computer } }, { candidate: { ...binding.candidate, connectionId: ids.old } },
  { candidate: { ...binding.candidate, generation: 9 } }, { predecessor: { ...binding.predecessor, generation: Number.MAX_SAFE_INTEGER } },
  { credentialEpoch: 0 }, { credential: '' }, { credential: { token: credential } }, { copiedReadiness: true }, { routeRegistrationId: ids.message }]) {
    assert.throws(() => parseMachineChannelAgentFrame(JSON.stringify({ ...ready, ...change })));
  }
  assert.throws(() => parseMachineChannelServerFrame(JSON.stringify(frame('machine.renew.state', { ...binding, state: { phase: 'promoted' } }))));
  assert.throws(() => parseMachineChannelServerFrame(JSON.stringify(frame('machine.renew.state', { ...binding, state: { phase: 'active' } }))));
  assert.throws(() => parseMachineChannelAgentFrame(JSON.stringify(frame('machine.capacity-report', { ...common, report: { ...report, admission: 'open' } }))));
});

test('N03 fences dispatch to the actual active connection/commit/epoch/assignment before journal admission', () => {
  const input = dispatch();
  const captured: MachineChannelSessionAuthority = { phase: 'active', connection: common.connection, assignment, credentialEpoch: 2, commitId: ids.commit, expiresAt: date };
  // Local session authority contains no credential token; the strict schema rejects one.
  const withToken = { ...captured, credential };
  assertMachineChannelDispatchSession(input, captured, Date.parse(committedAt));
  for (const changed of [{ connection: { ...input.connection, connectionId: ids.old } },
  { connection: { ...input.connection, generation: 7 } }, { credentialEpoch: 3 }, { commitId: null }]) {
    assert.throws(() => assertMachineChannelDispatchSession({ ...input, ...changed }, captured, Date.parse(committedAt)));
  }
  assert.throws(() => assertMachineChannelDispatchSession(input, { ...captured, assignment: { ...assignment, userId: 'foreign' } }, Date.parse(committedAt)));
  assert.throws(() => assertMachineChannelDispatchSession(input, captured, Date.parse(date)));
  for (const phase of ['candidate-preparing', 'candidate-armed', 'predecessor-quiesced', 'retired', 'closed']) {
    assert.throws(() => Reflect.apply(assertMachineChannelDispatchSession, undefined, [input, { ...captured, phase }, Date.parse(committedAt)]));
  }
  assert.throws(() => assertMachineChannelDispatchSession(input, withToken, Date.parse(committedAt)));
});

test('RSH-C2 requires exact millisecond v3 wire dates while legacy date representations remain unchanged', () => {
  const canonical = challenge();
  assert.equal(parseMachineChannelInitialChallenge(MACHINE_NATIVE_SUBPROTOCOL, JSON.stringify(canonical)).expiresAt, date);
  const promoted = frame('machine.renew.state', { ...binding, state: { phase: 'promoted', commitId: ids.commit, committedAt, expiresAt: date } });
  assert.deepEqual(parseMachineChannelServerFrame(JSON.stringify(promoted)), promoted);
  for (const expiresAt of ['2030-01-01T00:00:30Z', '2030-01-01T00:00:30.0Z',
    '2030-01-01T00:00:30.00Z', '2030-01-01T00:00:30.0000Z', '2030-01-01T00:00:30.000000Z']) {
    const nonMillisecondCommit = expiresAt.replace('00:00:30', '00:00:22');
    assert.throws(() => parseMachineChannelInitialChallenge(MACHINE_NATIVE_SUBPROTOCOL, JSON.stringify({ ...canonical, expiresAt })));
    assert.throws(() => parseMachineChannelServerFrame(JSON.stringify(frame('machine.renew.prepared',
      { ...binding, credential, expiresAt, prepareExpiresAt: committedAt }))));
    assert.throws(() => parseMachineChannelServerFrame(JSON.stringify(frame('machine.renew.state',
      { ...binding, state: { phase: 'promoted', commitId: ids.commit, committedAt, expiresAt } }))));
    assert.throws(() => parseMachineChannelServerFrame(JSON.stringify(frame('machine.renew.state',
      { ...binding, state: { phase: 'promoted', commitId: ids.commit, committedAt: nonMillisecondCommit, expiresAt: date } }))));
    const legacy = {
      version: 1, id: ids.message, kind: 'machine.challenge', nonce: proof.nonce,
      expiresAt, serverAudience: 'wss://control.example/workspace-machines/connect'
    };
    assert.deepEqual(parseServerFrame(JSON.stringify(legacy)), legacy);
    assert.deepEqual(parseMachineManagementServerFrame(JSON.stringify(legacy)), legacy);
  }
});

test('N03 preserves nested operation bytes/digest, blocks v2 workload dispatch and bounds UTF-8 before parsing', () => {
  const input = dispatch(), operation = { ...input.operation, id: ids.handover.toUpperCase() };
  const { requestDigest: _digest, ...request } = operation;
  operation.requestDigest = operationDigest(request);
  const parsed = parseMachineChannelServerFrame(JSON.stringify({ ...input, connection: { ...input.connection, machineId: ids.machine.toUpperCase() }, operation }));
  assert.equal(parsed.kind, 'operation.dispatch');
  if (parsed.kind !== 'operation.dispatch') throw new Error('Missing dispatch');
  assert.equal(parsed.connection.machineId, ids.machine);
  assert.equal(parsed.operation.id, operation.id);
  assert.equal(parsed.operation.requestDigest, operation.requestDigest);
  assert.throws(() => parseMachineChannelServerFrame(JSON.stringify({ ...input, operation: { ...input.operation, version: 2 } })));
  assert.throws(() => parseMachineChannelServerFrame(JSON.stringify({ ...input, operation: { ...input.operation, requestDigest: 'f'.repeat(64) } })));
  for (const parse of [parseMachineChannelAgentFrame, parseMachineChannelServerFrame]) {
    assert.throws(() => parse('x'.repeat(MAX_MACHINE_FRAME_BYTES + 1)), /exceeds/);
    assert.throws(() => parse('é'.repeat(MAX_MACHINE_FRAME_BYTES / 2 + 1)), /exceeds/);
    assert.throws(() => Reflect.apply(parse, undefined, [Buffer.from(JSON.stringify(challenge()))]));
    assert.throws(() => parse('{'));
    assert.throws(() => parse(JSON.stringify({ ...challenge(), version: 4 })));
  }
});


test('initial association has exact original enrollment bytes and an assignment-only correlated ACK', () => {
  const original = { version: 3 as const, id: ids.message, kind: 'machine.enroll' as const, ...proof, enrollmentToken: credential, architecture: 'linux/amd64' as const, agentVersion: 'fixture' };
  const request = { version: 3 as const, id: ids.message, kind: 'machine.initial-associate' as const, original };
  assert.deepEqual(parseMachineChannelAgentFrame(JSON.stringify(request)), request);
  const ack = {
    version: 3 as const, id: ids.commit, kind: 'machine.initial-associated' as const, requestId: ids.message,
    requestSha256: initialHostedAssociationRequestDigest(original), connectionId: ids.candidate, assignment, credentialEpoch: 1, expiresAt: date
  };
  assert.deepEqual(parseMachineChannelServerFrame(JSON.stringify(ack)), ack);
  assert(!('credential' in ack) && !('connection' in ack));
  assert.equal(initialHostedAssociationRequestDigest({ ...original }), ack.requestSha256);
  for (const bad of [{ ...request, id: ids.old }, { ...request, grant: true }, { ...request, original: { ...original, powerProof: {} } }]) assert.equal(MachineChannelInitialAssociateFrameSchema.safeParse(bad).success, false);
  for (const bad of [{ ...ack, credential }, { ...ack, connection: binding.candidate }, { ...ack, capacity: report }, { ...ack, requestSha256: 'bad' }]) assert.equal(MachineChannelInitialAssociatedFrameSchema.safeParse(bad).success, false);
  for (const parse of [parseAgentFrame, parseMachineManagementAgentFrame]) assert.throws(() => parse(JSON.stringify(request)));
  for (const parse of [parseServerFrame, parseMachineManagementServerFrame]) assert.throws(() => parse(JSON.stringify(ack)));
});
