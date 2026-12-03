import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { machineProof } from './signing.js';
import { machineRenewalProof, machineRenewalRequestDigest, signMachineRenewalProof, verifyMachineRenewalProof,
  type MachineRenewalProof } from './renewalProof.js';

function proof(publicKey = 'A'.repeat(43)): MachineRenewalProof {
  const machineId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  return { version: 3, purpose: 'ordinary-renewal', audience: 'wss://control.example/machines', nonce: 'a'.repeat(64), machineId, publicKey,
    handoverId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    assignment: { machineId, userId: 'owner', computerId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', assignmentGeneration: 1 }, credentialEpoch: 2,
    predecessor: { machineId, connectionId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', generation: 7 },
    candidateConnectionId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', predecessorCredentialHash: 'f'.repeat(64) };
}
test('N04 fixes the full domain-separated transcript independently of input key order', () => {
  const input = proof();
  const expected = '{"version":3,"purpose":"ordinary-renewal","audience":"wss://control.example/machines","nonce":"' + 'a'.repeat(64)
    + '","machineId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","publicKey":"' + 'A'.repeat(43)
    + '","handoverId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","assignment":{"machineId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","userId":"owner","computerId":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","assignmentGeneration":1},"credentialEpoch":2,"predecessor":{"machineId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","connectionId":"dddddddd-dddd-4ddd-8ddd-dddddddddddd","generation":7},"candidateConnectionId":"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee","predecessorCredentialHash":"'
    + 'f'.repeat(64) + '"}';
  assert.equal(machineRenewalProof(input).toString('utf8'), expected);
  const reordered = Object.fromEntries(Object.entries(input).reverse());
  assert.equal(machineRenewalProof(reordered).toString('utf8'), expected);
  assert.deepEqual(machineRenewalProof({ ...input, machineId: input.machineId.toUpperCase(),
    assignment: { ...input.assignment, machineId: input.machineId.toUpperCase(), computerId: input.assignment.computerId.toUpperCase() },
    predecessor: { ...input.predecessor, machineId: input.machineId.toUpperCase(), connectionId: input.predecessor.connectionId.toUpperCase() },
    candidateConnectionId: input.candidateConnectionId.toUpperCase(), handoverId: input.handoverId.toUpperCase() }), Buffer.from(expected));
  assert.equal(machineRenewalRequestDigest(input), machineRenewalRequestDigest({ ...input }));
  assert.notEqual(machineRenewalRequestDigest(input), machineRenewalRequestDigest({ ...input, predecessorCredentialHash: 'e'.repeat(64) }));
});

test('N04 uses actual Ed25519 and independently bound expected context for every signed field', () => {
  const keys = generateKeyPairSync('ed25519'), input = proof(keys.publicKey.export({ format: 'jwk' }).x!);
  const signature = signMachineRenewalProof(input, keys.privateKey);
  assert(verifyMachineRenewalProof(input, signature, input));
  assert(verify(null, machineRenewalProof(input), keys.publicKey, Buffer.from(signature, 'base64url')));
  const foreignMachine = '11111111-1111-4111-8111-111111111111';
  const mutations: MachineRenewalProof[] = [
    { ...input, audience: 'wss://other.example/machines' }, { ...input, nonce: 'b'.repeat(64) },
    { ...input, machineId: foreignMachine, assignment: { ...input.assignment, machineId: foreignMachine }, predecessor: { ...input.predecessor, machineId: foreignMachine } },
    { ...input, handoverId: foreignMachine }, { ...input, assignment: { ...input.assignment, userId: 'other' } },
    { ...input, assignment: { ...input.assignment, computerId: foreignMachine } },
    { ...input, assignment: { ...input.assignment, assignmentGeneration: 2 } }, { ...input, credentialEpoch: 3 },
    { ...input, predecessor: { ...input.predecessor, connectionId: foreignMachine } },
    { ...input, predecessor: { ...input.predecessor, generation: 8 } }, { ...input, candidateConnectionId: foreignMachine },
    { ...input, predecessorCredentialHash: 'b'.repeat(64) },
  ];
  for (const changed of mutations) {
    assert(!verifyMachineRenewalProof(changed, signature, input));
    const newlySigned = signMachineRenewalProof(changed, keys.privateKey);
    assert(verifyMachineRenewalProof(changed, newlySigned, changed));
    assert(!verifyMachineRenewalProof(changed, newlySigned, input));
  }
});

test('N04 refuses a self-signed foreign key, old-purpose/version signatures and wrong signing key', () => {
  const trusted = generateKeyPairSync('ed25519'), foreign = generateKeyPairSync('ed25519');
  const expected = proof(trusted.publicKey.export({ format: 'jwk' }).x!), changed = { ...expected, publicKey: foreign.publicKey.export({ format: 'jwk' }).x! };
  const selfSigned = signMachineRenewalProof(changed, foreign.privateKey);
  assert(verifyMachineRenewalProof(changed, selfSigned, changed));
  assert(!verifyMachineRenewalProof(changed, selfSigned, expected));
  assert.throws(() => signMachineRenewalProof(expected, foreign.privateKey), /signing authority/);
  assert.throws(() => signMachineRenewalProof(expected, trusted.publicKey), /signing authority/);
  const legacy = machineProof({ purpose: 'authenticate', audience: expected.audience, nonce: expected.nonce,
    machineId: expected.machineId, publicKey: expected.publicKey });
  const legacySignature = sign(null, legacy, trusted.privateKey).toString('base64url');
  assert(!verifyMachineRenewalProof(expected, legacySignature, expected));
  const signature = signMachineRenewalProof(expected, trusted.privateKey);
  assert(!verify(null, legacy, trusted.publicKey, Buffer.from(signature, 'base64url')));
  assert(!verifyMachineRenewalProof({ ...expected, version: 1 }, signature, expected));
  assert(!verifyMachineRenewalProof({ ...expected, purpose: 'authenticate' }, signature, expected));
});

test('N04 refuses malformed proof/signature without leaking contents or accepting caller metadata', () => {
  const keys = generateKeyPairSync('ed25519'), input = proof(keys.publicKey.export({ format: 'jwk' }).x!);
  const signature = signMachineRenewalProof(input, keys.privateKey);
  for (const malformed of [null, {}, { ...input, grantApproved: true }, { ...input, audience: 'https://control.example/machines' },
    { ...input, audience: 'wss://control.example/machines?bypass=1' }, { ...input, nonce: '' },
    { ...input, candidateConnectionId: input.predecessor.connectionId }, { ...input, predecessorCredentialHash: null }]) {
    assert(!verifyMachineRenewalProof(malformed, signature, input));
    assert.throws(() => machineRenewalProof(malformed), /Invalid machine renewal proof/);
  }
  for (const malformed of [undefined, null, '', 'a'.repeat(85), 'a'.repeat(87), signature + '=', {}, 17]) {
    assert(!verifyMachineRenewalProof(input, malformed, input));
  }
});