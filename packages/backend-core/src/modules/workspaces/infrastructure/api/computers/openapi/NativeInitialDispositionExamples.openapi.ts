import { CapacityChallengeHeaderSchema, OriginalCapacityNativeBirthSchema, NativeCapacityPhaseRecordSchema,
  NativeInitialArmDispositionRequestSchema, NativeInitialArmDispositionSchema, MachineCapacityPolicySchema,
  activeCapacityHeldSetDigest, activeCapacityValueDigest, machineCapacityPolicyDigest, nativeInitialDispositionRequestDigest,
  nativeInitialPhaseDigest } from '@gaia-framework/workspace-machine-protocol';

const id = (suffix: string) => '00000000-0000-4000-8000-' + suffix.padStart(12, '0');
const assignment = { machineId: id('206'), computerId: id('201'), userId: 'owner-example', assignmentGeneration: 1 };
const priorPolicy = MachineCapacityPolicySchema.parse({ version: 1, id: id('205'), revision: 1, assignment,
  configDigest: 'a'.repeat(64), total: { cpuMillis: 2000, memoryBytes: 2147483648 },
  placement: { profileId: 'native-headless', profileRevision: 'b'.repeat(64) }, approvedSpecDigest: 'c'.repeat(64) });
const activationId = id('207');
const header = CapacityChallengeHeaderSchema.parse({ version: 1, profile: 'gaia-native-active-capacity-challenge-v1',
  activationId, challenge: 'd'.repeat(64), policy: priorPolicy, policyDigest: machineCapacityPolicyDigest(priorPolicy),
  heldSetRevision: '1', heldSetSha256: activeCapacityHeldSetDigest([]), rowCount: 0, pageCount: 0, aggregateBytes: 2,
  current: { assignment, connectionId: id('208'), connectionGeneration: 1, credentialEpoch: 1,
    routeOwnerInstanceId: 'api-example', routeRegistrationId: id('209'), powerEpoch: 0, deadlineUtc: '2026-11-13T12:00:00.000Z' } });
const birth = OriginalCapacityNativeBirthSchema.parse({ version: 1, profile: 'gaia-original-native-capacity-birth-v1',
  policySha256: 'e'.repeat(64), configurationSha256: 'f'.repeat(64), configDigest: priorPolicy.configDigest,
  installationId: id('210'), bootId: id('211'), service: { invocationId: '1'.repeat(32), pid: 1042, startTicks: '123456' },
  cgroup: { path: '/gaiaworkloads.slice', dev: '27', ino: '1043', cpuMax: ['200000', '100000'], memoryMax: '2147483648',
    memorySwapMax: '0', pidsMax: '4096', ancestorEffectiveLimitsSha256: '2'.repeat(64) },
  daemon: { unit: 'docker.service', pid: 703, startTicks: '12340', invocationId: '3'.repeat(32), dockerId: 'example-daemon',
    endpointDev: '26', endpointIno: '1753', configurationSha256: '4'.repeat(64) } });
const headerSha256 = nativeInitialPhaseDigest({ version: 1, profile: 'gaia-original-native-capacity-phase-v1',
  kind: 'header', activationId, header });
const arm = NativeCapacityPhaseRecordSchema.options[2].parse({ version: 1, profile: 'gaia-original-native-capacity-phase-v1',
  kind: 'arm', activationId, headerSha256, pagesSha256: activeCapacityValueDigest([]), heldSetSha256: header.heldSetSha256,
  nativeBirth: birth, completeWriterInventorySha256: '5'.repeat(64), protectedSourceSha256: '6'.repeat(64) });
/** Entirely synthetic public examples; neither message is a native proof or executable approval. */
export const nativeInitialDispositionRequestExample = NativeInitialArmDispositionRequestSchema.parse({ version: 1,
  recoveryId: id('212'), machineId: assignment.machineId, assignmentGeneration: 1, expectedComputerRevision: 2,
  nextPolicyId: id('213'), original: { activationId, headerSha256, arm },
  previous: { releaseId: id('214'), manifestSha256: '7'.repeat(64), selectionSha256: '8'.repeat(64),
    configurationSha256: birth.configurationSha256, configDigest: priorPolicy.configDigest, nativePolicySha256: birth.policySha256,
    serviceSha256: '9'.repeat(64), bootstrapSha256: '0'.repeat(64) },
  next: { releaseId: id('215'), manifestSha256: 'b'.repeat(64), configurationSha256: 'c'.repeat(64),
    configDigest: 'd'.repeat(64), nativePolicySha256: '1'.repeat(64) } });
export const nativeInitialDispositionExample = NativeInitialArmDispositionSchema.parse({ version: 1,
  profile: 'gaia-initial-native-arm-disposition-v1', recoveryId: nativeInitialDispositionRequestExample.recoveryId,
  assignment, computerRevision: 2, machineIdentity: { publicKeySha256: '2'.repeat(64), credentialEpoch: 1 },
  original: { ...nativeInitialDispositionRequestExample.original, header, armSha256: nativeInitialPhaseDigest(arm) },
  previous: nativeInitialDispositionRequestExample.previous, next: nativeInitialDispositionRequestExample.next,
  priorPolicy, nextPolicy: { ...priorPolicy, id: nativeInitialDispositionRequestExample.nextPolicyId,
    configDigest: nativeInitialDispositionRequestExample.next.configDigest }, approvedAt: '2026-11-13T12:05:00.000Z',
  requestSha256: nativeInitialDispositionRequestDigest(nativeInitialDispositionRequestExample), state: 'closed-before-sql-commit' });
