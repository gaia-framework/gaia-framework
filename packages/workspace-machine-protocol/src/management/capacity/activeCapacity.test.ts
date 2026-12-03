import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MachineCapacityPolicySchema } from './capacity.js';
import { machineCapacityPolicyDigest, machineCapacitySpecDigest } from '../session/signing.js';
import {
  ActiveCapacityChallengePages, ActiveCapacityEnsureOperationSchema, ActiveCapacityRetirementOperationSchema,
  ActiveCapacityObservationSchema, CapacityChallengeHeaderSchema, NativeCapacityStaticPolicySchema,
  activeCapacityHeldSetDigest, activeCapacityOperationDigest, originalNativeCapacityPolicyBytes,
  parseOriginalNativeCapacityPolicyBytes, encodeActiveCapacityServerFrame, parseActiveCapacityServerFrame,
  ActiveCapacityHeldWriterSchema, ACTIVE_CAPACITY_PAGE_ROWS, ACTIVE_CAPACITY_MAX_ROWS
} from './activeCapacity.js';

const id = (value: number) => `00000000-0000-4000-8000-${value.toString(16).padStart(12, '0')}`;
const spec = {
  supervisorImage: `sha256:${'a'.repeat(64)}`, workloadImage: `sha256:${'b'.repeat(64)}`,
  gui: false, cpuMillis: 1000, memoryBytes: 536_870_912
};
const assignment = { computerId: id(1), machineId: id(2), userId: 'synthetic-owner', assignmentGeneration: 1 };
const policy = MachineCapacityPolicySchema.parse({
  version: 1, id: id(3), revision: 1, assignment,
  configDigest: 'c'.repeat(64), total: { cpuMillis: 4000, memoryBytes: 8_589_934_592 },
  placement: { profileId: 'native', profileRevision: 'd'.repeat(64) }, approvedSpecDigest: machineCapacitySpecDigest(spec)
});
function rows(count: number) {
  return Array.from({ length: count }, (_, index) => ActiveCapacityHeldWriterSchema.parse({
    reservationId: id(100_000 + index), ensureOperationId: id(200_000 + index),
    binding: { ...assignment, workspaceId: id(300_000 + index), workspaceGeneration: 1 },
    requestDigest: 'e'.repeat(64), specDigest: machineCapacitySpecDigest(spec), cpuMillis: '1000', memoryBytes: '536870912',
    origin: index % 2 ? 'reconciled-legacy' : 'accepted-active-v3', startPhase: index % 2 ? 'unknown' : 'running'
  }));
}

function fixture(count: number) {
  const inventory = rows(count);
  const header = CapacityChallengeHeaderSchema.parse({
    version: 1, profile: 'gaia-native-active-capacity-challenge-v1',
    activationId: id(4), challenge: 'f'.repeat(64), policy, policyDigest: machineCapacityPolicyDigest(policy),
    heldSetRevision: '1', heldSetSha256: activeCapacityHeldSetDigest(inventory), rowCount: count,
    pageCount: Math.ceil(count / ACTIVE_CAPACITY_PAGE_ROWS), aggregateBytes: Buffer.byteLength(JSON.stringify(inventory)),
    current: {
      assignment, connectionId: id(5), connectionGeneration: 2, credentialEpoch: 3,
      routeOwnerInstanceId: 'synthetic-backend', routeRegistrationId: 'synthetic-route', powerEpoch: 0,
      deadlineUtc: '2030-01-01T00:00:00.000Z'
    }
  });
  const pages = Array.from({ length: header.pageCount }, (_, ordinal) => ({
    version: 1 as const,
    activationId: header.activationId, heldSetRevision: header.heldSetRevision, ordinal,
    rows: inventory.slice(ordinal * ACTIVE_CAPACITY_PAGE_ROWS, (ordinal + 1) * ACTIVE_CAPACITY_PAGE_ROWS)
  }));
  return { inventory, header, pages };
}

function staticPolicy() {
  return NativeCapacityStaticPolicySchema.parse({
    version: 1, profile: 'linux-native-cgroup2-systemd-docker-v1',
    installationId: 'synthetic-installation', total: policy.total, hostReserve: { cpuMillis: 1000, memoryBytes: 4_294_967_296 },
    build: {
      kernelRelease: '6.8.0-qualified', kernelImageSha256: '1'.repeat(64), systemdVersion: '255.4',
      systemdExecutableSha256: '2'.repeat(64), dockerVersion: '29.1.3', dockerExecutableSha256: '3'.repeat(64),
      containerdExecutableSha256: '4'.repeat(64), runcExecutableSha256: '5'.repeat(64), nodeExecutableSha256: '6'.repeat(64),
      agentReleaseSha256: '7'.repeat(64), sliceTemplateSha256: '8'.repeat(64), daemonConfigurationSha256: '9'.repeat(64),
      independentlyQualifiedNativeProfileSha256: 'a'.repeat(64)
    }, domain: {
      cgroupVersion: 2, cgroupDriver: 'systemd',
      sliceUnit: 'gaiaworkloads.slice', cpuPeriodMicros: 100000, memorySwapMax: '0', pidsMax: 4096
    }
  });
}

test('bounded challenge retains the complete empty, partial-page and8192-row original inventory', () => {
  for (const count of [0, 1, 32, 33, ACTIVE_CAPACITY_MAX_ROWS]) {
    const { header, inventory, pages } = fixture(count), original = new ActiveCapacityChallengePages(header);
    for (const page of pages) original.add(page);
    const actual = original.finish(header.activationId, header.heldSetRevision);
    assert.deepEqual(actual, inventory);
    assert(Object.isFrozen(actual));
    assert.throws(() => original.finish(header.activationId, header.heldSetRevision));
  }
});

test('page failure permanently seals the same accumulator; valid later input cannot repair it', () => {
  const { header, pages } = fixture(33);
  for (const invalid of [{ ...pages[0], ordinal: 1 }, { ...pages[0], activationId: id(9) },
  { ...pages[0], heldSetRevision: '2' }, { ...pages[0], rows: pages[0].rows.slice(1) }]) {
    const original = new ActiveCapacityChallengePages(header);
    assert.throws(() => original.add(invalid));
    assert.throws(() => original.add(pages[0]));
    assert.throws(() => original.finish(header.activationId, header.heldSetRevision));
  }
});

test('missing, duplicated, changed and overcharged pages never become complete snapshots', () => {
  const { header, pages } = fixture(33);
  const missing = new ActiveCapacityChallengePages(header);
  missing.add(pages[0]);
  assert.throws(() => missing.finish(header.activationId, header.heldSetRevision));
  const duplicate = new ActiveCapacityChallengePages(header);
  duplicate.add(pages[0]);
  assert.throws(() => duplicate.add(pages[0]));
  const shortBudget = new ActiveCapacityChallengePages({ ...header, aggregateBytes: header.aggregateBytes - 1 });
  shortBudget.add(pages[0]);
  assert.throws(() => shortBudget.add(pages[1]));
  const changed = new ActiveCapacityChallengePages(header);
  changed.add(pages[0]);
  changed.add({ ...pages[1], rows: [{ ...pages[1].rows[0], cpuMillis: '2000' }] });
  assert.throws(() => changed.finish(header.activationId, header.heldSetRevision));
  const foreign = new ActiveCapacityChallengePages(header);
  foreign.add(pages[0]);
  foreign.add({ ...pages[1], rows: [{ ...pages[1].rows[0], binding: { ...pages[1].rows[0].binding, userId: 'foreign' } }] });
  assert.throws(() => foreign.finish(header.activationId, header.heldSetRevision));
});

test('snapshot headers and accepted pages cannot be mutated after validation', () => {
  const { header, inventory, pages } = fixture(1), original = new ActiveCapacityChallengePages(header);
  assert.equal(Reflect.set(original.header, 'rowCount', 0), false);
  assert.equal(Reflect.set(original.header.policy.total, 'cpuMillis', 1), false);
  const expected = inventory.map(row => ActiveCapacityHeldWriterSchema.parse(row));
  original.add(pages[0]);
  pages[0].rows[0].cpuMillis = '2000';
  assert.deepEqual(original.finish(header.activationId, header.heldSetRevision), expected);
});

test('strict held snapshot keeps older assignment and unknown rows but rejects duplicate original identities', () => {
  const { header, pages } = fixture(1);
  const older = {
    ...pages[0].rows[0], binding: {
      ...pages[0].rows[0].binding,
      machineId: id(800), assignmentGeneration: 7
    }, startPhase: 'unknown' as const
  };
  const rows = [older];
  const original = new ActiveCapacityChallengePages({
    ...header, heldSetSha256: activeCapacityHeldSetDigest(rows),
    aggregateBytes: Buffer.byteLength(JSON.stringify(rows))
  });
  original.add({ ...pages[0], rows });
  assert.deepEqual(original.finish(header.activationId, header.heldSetRevision), rows);
  const two = fixture(2), duplicate = [two.inventory[0], { ...two.inventory[1], ensureOperationId: two.inventory[0].ensureOperationId }];
  const conflict = new ActiveCapacityChallengePages({
    ...two.header, heldSetSha256: activeCapacityHeldSetDigest(duplicate),
    aggregateBytes: Buffer.byteLength(JSON.stringify(duplicate))
  });
  conflict.add({ ...two.pages[0], rows: duplicate });
  assert.throws(() => conflict.finish(two.header.activationId, two.header.heldSetRevision));
});

test('static native input is exact UTF8 data, not a config/self-digest or future birth declaration', () => {
  const policy = staticPolicy(), bytes = originalNativeCapacityPolicyBytes(policy);
  assert.deepEqual(parseOriginalNativeCapacityPolicyBytes(bytes), policy);
  for (const bad of [Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]), Buffer.concat([bytes, Buffer.from('\n')]),
  Buffer.from(' ' + bytes.toString()), Buffer.from(bytes.toString().replace('"version":1', '"version":1,"version":1')),
  Buffer.from(JSON.stringify({ ...policy, configDigest: 'e'.repeat(64) })),
  Buffer.from(JSON.stringify({ ...policy, bootId: id(6) })),
  Buffer.from(JSON.stringify({ ...policy, policySha256: 'e'.repeat(64) })),
  Buffer.from(JSON.stringify({ ...policy, domain: { ...policy.domain, sliceUnit: '../../foreign.slice' } }))]) {
    assert.throws(() => parseOriginalNativeCapacityPolicyBytes(bad));
  }
});

test('active-v3 uses independent digest and never treats a prepared-v2 envelope as committed', () => {
  const request = {
    version: 3 as const, id: id(40), kind: 'workspace.ensure' as const,
    binding: { ...assignment, workspaceId: id(41), workspaceGeneration: 1 },
    policy: { id: policy.id, revision: policy.revision, digest: machineCapacityPolicyDigest(policy), configDigest: policy.configDigest },
    activation: {
      version: 1 as const, activationId: id(4), activationGeneration: 1,
      policyDigest: machineCapacityPolicyDigest(policy), nativeBoundaryDigest: 'e'.repeat(64)
    },
    reservation: { id: id(42), ensureOperationId: id(43) }, specDigest: machineCapacitySpecDigest(spec), spec
  };
  const one = { ...request, requestDigest: activeCapacityOperationDigest(request) };
  assert.deepEqual(ActiveCapacityEnsureOperationSchema.parse(one), one);
  assert.equal(activeCapacityOperationDigest(Object.fromEntries(Object.entries(request).reverse())), one.requestDigest);
  assert.equal(ActiveCapacityEnsureOperationSchema.safeParse({ ...one, version: 2 }).success, false);
  const changed = { ...request, policy: { ...request.policy, digest: 'f'.repeat(64) } };
  assert.equal(ActiveCapacityEnsureOperationSchema.safeParse({ ...changed, requestDigest: activeCapacityOperationDigest(changed) }).success, false);
  assert.equal(ActiveCapacityEnsureOperationSchema.safeParse({ ...one, specDigest: 'f'.repeat(64) }).success, false);
  const frame = {
    version: 4 as const, id: id(44), credentialEpoch: 1,
    kind: 'capacity.operation-dispatch' as const, operation: ActiveCapacityEnsureOperationSchema.parse(one),
    authority: {
      workspaceId: id(41), generation: 1, token: 'synthetic-token-'.repeat(3), refreshToken: 'synthetic-refresh-'.repeat(3),
      httpUrl: 'https://callback.example.test', websocketUrl: 'wss://callback.example.test/runner', expiresAt: '2030-01-01T00:00:00.000Z'
    }
  };
  const wire = encodeActiveCapacityServerFrame(frame);
  assert.deepEqual(parseActiveCapacityServerFrame(wire), frame);
  assert.throws(() => parseActiveCapacityServerFrame(' ' + wire));
  assert.throws(() => parseActiveCapacityServerFrame(wire.replace('"version":4', '"version":4,"version":4')));
});

test('active retirement coverage and terminal observations require actual linked proof data', () => {
  const request = {
    version: 3 as const, id: id(50), kind: 'workspace.stop' as const,
    binding: { ...assignment, workspaceId: id(51), workspaceGeneration: 2 },
    policy: { id: policy.id, revision: 1, digest: machineCapacityPolicyDigest(policy), configDigest: policy.configDigest },
    activation: {
      version: 1 as const, activationId: id(4), activationGeneration: 1,
      policyDigest: machineCapacityPolicyDigest(policy), nativeBoundaryDigest: 'e'.repeat(64)
    },
    fenceThroughGeneration: 2, retirements: [{
      reservationId: id(52), ensureOperationId: id(53), workspaceGeneration: 1,
      specDigest: machineCapacitySpecDigest(spec)
    }]
  };
  const one = { ...request, requestDigest: activeCapacityOperationDigest(request) };
  assert.deepEqual(ActiveCapacityRetirementOperationSchema.parse(one), one);
  const duplicated = { ...request, retirements: [...request.retirements, request.retirements[0]] };
  assert.equal(ActiveCapacityRetirementOperationSchema.safeParse({
    ...duplicated,
    requestDigest: activeCapacityOperationDigest(duplicated)
  }).success, false);
  assert.equal(ActiveCapacityObservationSchema.safeParse({
    operationId: one.id, requestDigest: one.requestDigest,
    state: 'stopped'
  }).success, false);
});


test('v4 publication response is strict SQL DATA tied to the original active body, never a v1-v3 downgrade', () => {
  const reference = {
    version: 1 as const, activationId: id(4), activationGeneration: 1,
    policyDigest: machineCapacityPolicyDigest(policy), nativeBoundaryDigest: 'e'.repeat(64)
  };
  const frame = {
    version: 4 as const, id: id(60), credentialEpoch: 3, kind: 'capacity.activate-published' as const,
    reference, nativeActiveSha256: 'f'.repeat(64)
  };
  assert.deepEqual(parseActiveCapacityServerFrame(encodeActiveCapacityServerFrame(frame)), frame);
  for (const bad of [{ ...frame, version: 3 }, { ...frame, nativeActiveSha256: undefined }, { ...frame, authority: true },
  { ...frame, reference: { ...reference, activationGeneration: 0 } }, { ...frame, nativeActiveSha256: 'F'.repeat(64) }]) {
    assert.throws(() => parseActiveCapacityServerFrame(JSON.stringify(bad)));
  }
});
