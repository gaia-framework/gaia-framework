import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { parseMachineAgentReleaseManifest, MAX_RELEASE_MANIFEST_BYTES, type MachineAgentReleaseManifest } from './manifest/MachineAgentReleaseManifest.js';
import { MAX_RELEASE_ARCHIVE_BYTES, type ReleaseArchiveCommitment } from './archive/MachineReleaseUstar.js';

export const PUBLISHED_NAMES = ['native-payload.tar', 'release-distribution.json', 'release-distribution.sig', 'release-manifest.json'] as const;
export const PUBLISHER_DESCRIPTOR_LIMIT = 65_536;
export const PUBLISHER_POLICY_LIMIT = 65_536;
export const PUBLISHER_DOMAIN = Buffer.from('GAIA-WORKSPACE-MACHINE-RELEASE-DESCRIPTOR\0v1\0', 'ascii');
export const publisherDigest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
export const publisherJson = (value: unknown): Buffer => Buffer.from(JSON.stringify(value, null, 2) + '\n');

export interface PublisherReleaseIntent {
  version: string;
  sourceRevision: string;
  sourceRef: string;
  architecture: MachineAgentReleaseManifest['architecture'];
  nodeMajor: 24;
  protocolVersion: 1;
  agentStateVersion: 1;
}
interface PublishedArtifact extends ReleaseArchiveCommitment { file: string }
export interface PublishedDescriptor extends PublisherReleaseIntent {
  formatVersion: 1;
  product: 'workspace-machine-agent';
  signatureAlgorithm: 'Ed25519';
  signingKeyId: string;
  imageId: string;
  manifest: PublishedArtifact;
  payload: PublishedArtifact;
}
interface PublisherKey { keyId: string; state: 'active' | 'revoked'; spkiDerBase64: string }
export interface CurrentPublisherPolicy {
  version: 1;
  status: 'enabled';
  generation: number;
  product: 'workspace-machine-agent';
  keys: PublisherKey[];
  revokedManifestSha256: string[];
  revokedDescriptorSha256: string[];
}
export interface PublisherPolicySnapshot {
  policy: CurrentPublisherPolicy;
  policySha256: string;
  minimumReleaseVersion: string;
  minimumGeneration: number;
}
export interface AuthenticatedPublishedTuple {
  descriptor: PublishedDescriptor;
  descriptorSha256: string;
  signatureSha256: string;
  manifestSha256: string;
  manifestBytes: number;
  payloadSha256: string;
  payloadBytes: number;
  signingKeyId: string;
}

export function publisherObject(value: unknown, names: readonly string[]): Record<string, unknown> {
  assert(value && typeof value === 'object' && !Array.isArray(value), 'Publisher object required');
  const object = value as Record<string, unknown>;
  assert.deepEqual(Object.keys(object).sort(compareOrdinalStrings), [...names].sort(compareOrdinalStrings), 'Publisher fields differ');
  return object;
}

export function publisherHash(value: unknown): asserts value is string {
  assert(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value), 'Publisher digest invalid');
}

export function publisherPositive(value: unknown): asserts value is number {
  assert(typeof value === 'number' && Number.isSafeInteger(value) && value > 0, 'Publisher count/generation invalid');
}

export function publisherVersion(value: unknown): asserts value is string {
  assert(typeof value === 'string' && /^(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})$/.test(value), 'Stable publisher version required');
}

export function comparePublisherVersions(left: string, right: string): number {
  publisherVersion(left);
  publisherVersion(right);
  const a = left.split('.').map(Number), b = right.split('.').map(Number);
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return Math.sign(a[index] - b[index]);
  return 0;
}

function canonical<T>(raw: Buffer, value: T): T {
  assert(raw.equals(publisherJson(value)), 'Publisher JSON must be canonical (including duplicate/UTF8 refusal)');
  return value;
}

export function assertPublisherIntent(value: PublisherReleaseIntent): void {
  publisherObject(value, ['version', 'sourceRevision', 'sourceRef', 'architecture', 'nodeMajor', 'protocolVersion', 'agentStateVersion']);
  publisherVersion(value.version);
  assert(/^[a-f0-9]{40}$/.test(value.sourceRevision));
  assert.equal(value.sourceRef, 'refs/tags/v' + value.version);
  assert(['linux/amd64', 'linux/arm64'].includes(value.architecture));
  assert.equal(value.nodeMajor, 24);
  assert.equal(value.protocolVersion, 1);
  assert.equal(value.agentStateVersion, 1);
}

function artifact(value: unknown, file: string, maximum: number): PublishedArtifact {
  const row = publisherObject(value, ['file', 'sha256', 'bytes']);
  assert.equal(row.file, file);
  publisherHash(row.sha256);
  publisherPositive(row.bytes);
  assert(row.bytes <= maximum);
  return { file, sha256: row.sha256, bytes: row.bytes };
}

export function parsePublishedDescriptor(raw: Buffer): PublishedDescriptor {
  assert(raw.length <= PUBLISHER_DESCRIPTOR_LIMIT);
  const v = publisherObject(JSON.parse(raw.toString('utf8')), ['formatVersion', 'product', 'signatureAlgorithm', 'signingKeyId',
    'version', 'sourceRevision', 'sourceRef', 'architecture', 'nodeMajor', 'protocolVersion', 'agentStateVersion', 'imageId', 'manifest', 'payload']);
  const intent = { version: v.version, sourceRevision: v.sourceRevision, sourceRef: v.sourceRef, architecture: v.architecture,
    nodeMajor: v.nodeMajor, protocolVersion: v.protocolVersion, agentStateVersion: v.agentStateVersion } as PublisherReleaseIntent;
  assertPublisherIntent(intent);
  assert.equal(v.formatVersion, 1);
  assert.equal(v.product, 'workspace-machine-agent');
  assert.equal(v.signatureAlgorithm, 'Ed25519');
  assert(typeof v.signingKeyId === 'string' && /^sha256:[a-f0-9]{64}$/.test(v.signingKeyId));
  assert(typeof v.imageId === 'string' && /^sha256:[a-f0-9]{64}$/.test(v.imageId));

  return canonical<PublishedDescriptor>(raw, { formatVersion: 1, product: 'workspace-machine-agent', signatureAlgorithm: 'Ed25519', signingKeyId: v.signingKeyId,
    ...intent, imageId: v.imageId, manifest: artifact(v.manifest, 'release-manifest.json', MAX_RELEASE_MANIFEST_BYTES),
    payload: artifact(v.payload, 'native-payload.tar', MAX_RELEASE_ARCHIVE_BYTES) });
}

function publisherKey(row: PublisherKey): KeyObject {
  publisherObject(row, ['keyId', 'state', 'spkiDerBase64']);
  assert(['active', 'revoked'].includes(row.state));
  assert(typeof row.spkiDerBase64 === 'string' && row.spkiDerBase64.length <= 2048);
  const der = Buffer.from(row.spkiDerBase64, 'base64');
  assert.equal(der.toString('base64'), row.spkiDerBase64);
  const key = createPublicKey({ key: der, type: 'spki', format: 'der' });
  assert.equal(key.asymmetricKeyType, 'ed25519');
  assert((key.export({ type: 'spki', format: 'der' }) as Buffer).equals(der));
  assert.equal(row.keyId, 'sha256:' + publisherDigest(der));
  return key;
}

function denyList(value: unknown): string[] {
  assert(Array.isArray(value) && value.length <= 1024);
  value.forEach(publisherHash);
  assert.equal(new Set(value).size, value.length);
  return value as string[];
}

export function parseCurrentPublisherPolicy(raw: Buffer, generation: number): CurrentPublisherPolicy {
  assert(raw.length <= PUBLISHER_POLICY_LIMIT);
  const v = publisherObject(JSON.parse(raw.toString('utf8')), ['version', 'status', 'generation', 'product', 'keys', 'revokedManifestSha256', 'revokedDescriptorSha256']);
  assert.equal(v.version, 1);
  assert.equal(v.status, 'enabled', 'Publisher policy disabled');
  assert.equal(v.product, 'workspace-machine-agent');
  publisherPositive(v.generation);
  assert.equal(v.generation, generation);
  assert(Array.isArray(v.keys) && v.keys.length > 0 && v.keys.length <= 8);
  const keys = v.keys as PublisherKey[];
  keys.forEach(publisherKey);
  assert.equal(new Set(keys.map(key => key.keyId)).size, keys.length);

  return canonical<CurrentPublisherPolicy>(raw, { version: 1, status: 'enabled', generation, product: 'workspace-machine-agent', keys: keys.map(row => ({ keyId: row.keyId, state: row.state, spkiDerBase64: row.spkiDerBase64 })),
    revokedManifestSha256: denyList(v.revokedManifestSha256), revokedDescriptorSha256: denyList(v.revokedDescriptorSha256) });
}

/** Authentication is content identity only; use requires the current guarded policy and complete private admission. */
export function authenticatePublishedRelease(descriptorBytes: Buffer, signature: Buffer, manifestBytes: Buffer,
  snapshot: PublisherPolicySnapshot, expected: PublisherReleaseIntent): AuthenticatedPublishedTuple {
  assertPublisherIntent(expected);
  const value = parsePublishedDescriptor(descriptorBytes), descriptorSha256 = publisherDigest(descriptorBytes);
  const key = snapshot.policy.keys.find(row => row.keyId === value.signingKeyId);
  assert(key?.state === 'active', 'Unknown/revoked publisher key');
  assert(snapshot.policy.generation >= snapshot.minimumGeneration, 'Publisher generation below independent floor');
  assert(comparePublisherVersions(value.version, snapshot.minimumReleaseVersion) >= 0, 'Release below independent version floor');
  assert(!snapshot.policy.revokedDescriptorSha256.includes(descriptorSha256), 'Revoked descriptor');
  assert(!snapshot.policy.revokedManifestSha256.includes(value.manifest.sha256), 'Revoked manifest');
  assert.equal(signature.length, 64);
  assert(verify(null, Buffer.concat([PUBLISHER_DOMAIN, descriptorBytes]), publisherKey(key), signature), 'Publisher signature refused');
  for (const [name, wanted] of Object.entries(expected)) assert.equal(value[name as keyof PublisherReleaseIntent], wanted, 'Published release intent mismatch');
  assert.equal(manifestBytes.length, value.manifest.bytes);
  assert.equal(publisherDigest(manifestBytes), value.manifest.sha256);
  const manifest = parseMachineAgentReleaseManifest(manifestBytes.toString('utf8'));
  assertManifestTuple(manifest, value);

  return { descriptor: value, descriptorSha256, signatureSha256: publisherDigest(signature), manifestSha256: value.manifest.sha256,
    manifestBytes: value.manifest.bytes, payloadSha256: value.payload.sha256, payloadBytes: value.payload.bytes, signingKeyId: value.signingKeyId };
}

function assertManifestTuple(manifest: MachineAgentReleaseManifest, descriptor: PublishedDescriptor): void {
  for (const name of ['sourceRevision', 'architecture', 'nodeMajor', 'protocolVersion', 'agentStateVersion', 'imageId'] as const) {
    assert.equal(manifest[name], descriptor[name], 'Signed manifest compatibility mismatch');
  }
}
