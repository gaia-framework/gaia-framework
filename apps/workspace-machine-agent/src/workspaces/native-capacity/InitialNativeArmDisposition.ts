import { createHash } from 'node:crypto';
import { NativeInitialArmDispositionSchema, activeCapacityValueDigest, activeCapacityHeldSetDigest, parseNativeCapacityPhaseBytes,
  type NativeInitialArmDisposition, type CapacityChallengeHeader } from '@gaia-framework/workspace-machine-protocol';

/** Strict historical DATA only. This decoder never creates ACTIVE, a seal or a native loan. */
export function assertDisposedInitialNativeArm(rows: ReadonlyMap<string, string>,
  input: NativeInitialArmDisposition): CapacityChallengeHeader {
  const disposition = NativeInitialArmDispositionSchema.parse(input), id = disposition.original.activationId;
  const headerName = id + '.header.json', armName = id + '.arm.json';
  if (rows.size !== 2 || !rows.has(headerName) || !rows.has(armName)) unavailable();
  const headerBytes = Buffer.from(rows.get(headerName)!), armBytes = Buffer.from(rows.get(armName)!);
  const head = parseNativeCapacityPhaseBytes(headerBytes, headerName), arm = parseNativeCapacityPhaseBytes(armBytes, armName);
  if (head.kind !== 'header' || arm.kind !== 'arm' || head.header.rowCount !== 0 || head.header.pageCount !== 0
    || head.header.aggregateBytes !== 2 || sha(headerBytes) !== disposition.original.headerSha256
    || sha(armBytes) !== disposition.original.armSha256 || arm.headerSha256 !== sha(headerBytes)
    || arm.pagesSha256 !== activeCapacityValueDigest([]) || arm.heldSetSha256 !== head.header.heldSetSha256
    || head.header.heldSetSha256 !== activeCapacityHeldSetDigest([])
    || activeCapacityValueDigest(head.header) !== activeCapacityValueDigest(disposition.original.header)
    || activeCapacityValueDigest(arm) !== activeCapacityValueDigest(disposition.original.arm)
    || arm.nativeBirth.configurationSha256 !== disposition.previous.configurationSha256
    || arm.nativeBirth.configDigest !== disposition.previous.configDigest
    || arm.nativeBirth.policySha256 !== disposition.previous.nativePolicySha256) unavailable();

  return head.header;
}

export function initialArmDispositionForActivation(dispositions: readonly NativeInitialArmDisposition[], activationId: string) {
  const matches = dispositions.filter(value => value.original.activationId === activationId);
  if (matches.length > 1) unavailable();
  return matches[0];
}

function sha(bytes: Buffer): string { return createHash('sha256').update(bytes).digest('hex'); }

function unavailable(): never { throw new Error('Initial native arm disposition history differs'); }
