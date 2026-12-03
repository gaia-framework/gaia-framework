import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import {
  blobDigest,
  blobLocation,
  blobSha,
  blobBytes,
  blobObjectId,
  BLOB_OBJECT_LIMIT,
  type BlobObject
} from '../catalog/FilesystemBlobCatalog.js';
import { requirePrivateFile as requireAzure } from '../bundle/RecoveryPrivateFiles.js';
import type { RecoveryCapturePlan } from '../catalog/RecoveryCoordinator.js';

export const AZURE_OBJECT_BYTES = 32 * 1024 ** 2;
export const AZURE_TOTAL_BYTES = 512 * 1024 ** 2;
export interface AzureRecoveryProfile {
  provider: 'azure';
  mode: 'cloud' | 'azurite';
  accountName: string;
  endpoint: string;
  containers: { name: string; etag: string }[];
  webhookBucket: string;
  configurationSha256: string;
  credentialIdentitySha256: string;
  endpointAuthoritySha256: string;
  completeWriterInventorySha256: string;
  storageOwnershipSha256: string;
}
export interface AzureRecoveryHeaders {
  contentType?: string;
  contentEncoding?: string;
  contentLanguage?: string;
  contentDisposition?: string;
  cacheControl?: string;
  contentMD5?: string;
}
export interface AzureRecoveryObject {
  bucket: string;
  key: string;
  bytes: number;
  etag: string;
  metadata: Record<string, string>;
  headers: AzureRecoveryHeaders;
  accessTier?: 'Hot';
}
export interface AzureCapturedObject extends AzureRecoveryObject {
  sha256: string;
}
/** Required deployment authority, not an ETag-shaped or digest-shaped substitute.
 * Recheck actual original endpoint/account/credential/mount/owner bindings, all writers,
 * external staging/restart aliases and the durable coordinator cut. Target additionally
 * proves every approved existing container is isolated/inactive and cannot admit readers.
 * Versioning, historical/deleted state, tags, custom encryption and active leases are
 * outside this small current-BlockBlob profile and must be absent/excluded by inventory.
 */
export interface AzureBlobRecoveryAuthority {
  assertCurrent(
    plan: RecoveryCapturePlan,
    profile: AzureRecoveryProfile,
    purpose: 'capture' | 'restore'
  ): Promise<void>;
}
export interface AzureRecoveryStore {
  readonly profile: AzureRecoveryProfile;
  inventory(): Promise<AzureRecoveryObject[]>;
  read(original: AzureRecoveryObject): Promise<Buffer>;
  create(original: AzureCapturedObject, bytes: Buffer): Promise<AzureRecoveryObject>;
}

export function validateAzureProfile(profile: AzureRecoveryProfile): void {
  requireAzure(profile.provider === 'azure' && (profile.mode === 'cloud' || profile.mode === 'azurite'));
  requireAzure(/^[a-z0-9]{3,24}$/.test(profile.accountName));
  requireAzure(azureEndpoint(profile.endpoint) === profile.endpoint);
  requireEndpointMode(profile);
  requireAzure(Array.isArray(profile.containers) && profile.containers.length > 0 && profile.containers.length <= 16);
  requireAzure(new Set(profile.containers.map((item) => item.name)).size === profile.containers.length);
  for (const item of profile.containers) {
    blobLocation(item.name, 'validation');
    azureEtag(item.etag);
  }
  requireAzure(profile.containers.some((item) => item.name === profile.webhookBucket));
  for (const hash of [
    profile.configurationSha256,
    profile.credentialIdentitySha256,
    profile.endpointAuthoritySha256,
    profile.completeWriterInventorySha256,
    profile.storageOwnershipSha256
  ])
    blobSha(hash);
}

function requireEndpointMode(profile: AzureRecoveryProfile): void {
  const url = new URL(profile.endpoint);
  if (profile.mode === 'cloud')
    requireAzure(
      url.protocol === 'https:' &&
        url.hostname === profile.accountName + '.blob.core.windows.net' &&
        url.pathname === '/'
    );
  else
    requireAzure((url.protocol === 'http:' || url.protocol === 'https:') && url.pathname === '/' + profile.accountName);
}

export function azureEndpoint(value: string): string {
  requireAzure(typeof value === 'string');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('Azure recovery endpoint refused');
  }
  requireAzure(!url.username && !url.password && !url.search && !url.hash);
  return url.toString().replace(/\/$/, '');
}

export function azureEtag(value: unknown): string {
  requireAzure(typeof value === 'string' && value.length >= 3 && value.length <= 256 && /^"[^"\r\n]+"$/.test(value));
  return value;
}

export function validateAzureObject(value: AzureRecoveryObject): void {
  requireAzure(
    Object.keys(value).every((name) =>
      ['bucket', 'key', 'bytes', 'etag', 'metadata', 'headers', 'accessTier', 'sha256'].includes(name)
    )
  );
  if ('sha256' in value) blobSha(value.sha256);
  blobLocation(value.bucket, value.key);
  azureEtag(value.etag);
  requireAzure(blobBytes(value.bytes) <= AZURE_OBJECT_BYTES);
  requireAzure(value.accessTier === undefined || value.accessTier === 'Hot');
  requireAzure(JSON.stringify(normalizeAzureMetadata(value.metadata)) === JSON.stringify(value.metadata));
  requireAzure(JSON.stringify(validateAzureHeaders(value.headers)) === JSON.stringify(value.headers));
}

export function normalizeAzureMetadata(input: Record<string, string> | undefined): Record<string, string> {
  const values = new Map<string, string>();
  const entries = Object.entries(input ?? {});
  requireAzure(entries.length <= 32);
  for (const [name, value] of entries) {
    const key = name.toLowerCase();
    requireAzure(/^[a-z_][a-z0-9_]{0,127}$/.test(key) && !values.has(key));
    requireAzure(typeof value === 'string' && value.length <= 4096);
    values.set(key, value);
  }
  const ordered = Object.fromEntries([...values.entries()].sort(([a], [b]) => compareOrdinalStrings(a, b)));
  requireAzure(Buffer.byteLength(JSON.stringify(ordered)) <= 8192);
  return ordered;
}

export function validateAzureHeaders(input: AzureRecoveryHeaders): AzureRecoveryHeaders {
  const result: AzureRecoveryHeaders = {};
  for (const name of [
    'contentType',
    'contentEncoding',
    'contentLanguage',
    'contentDisposition',
    'cacheControl'
  ] as const) {
    const value = input[name];
    if (value !== undefined) {
      requireAzure(typeof value === 'string' && value.length <= 8192 && !/[\r\n]/.test(value));
      result[name] = value;
    }
  }
  if (input.contentMD5 !== undefined) {
    requireAzure(typeof input.contentMD5 === 'string' && /^[A-Za-z0-9+/]{22}==$/.test(input.contentMD5));
    result.contentMD5 = input.contentMD5;
  }
  requireAzure(Object.keys(input).every((name) => Object.hasOwn(result, name)));
  return result;
}

export function requireAzureInventory(
  expected: readonly BlobObject[],
  actual: readonly AzureRecoveryObject[],
  profile: { readonly containers: readonly { name: string }[] }
): void {
  requireAzure(actual.length <= BLOB_OBJECT_LIMIT && actual.length === expected.length);
  const identities = new Set<string>();
  for (let index = 0; index < actual.length; index++) {
    const object = actual[index],
      wanted = expected[index];
    validateAzureObject(object);
    requireAzure(profile.containers.some((item) => item.name === object.bucket));
    const id = blobObjectId(object);
    requireAzure(!identities.has(id) && id === blobObjectId(wanted));
    identities.add(id);
    if (wanted.bytes !== undefined) requireAzure(object.bytes === wanted.bytes);
  }
}

export function sameAzureObject(original: AzureRecoveryObject, current: AzureRecoveryObject): void {
  requireAzure(blobDigest(azureObjectIdentity(original)) === blobDigest(azureObjectIdentity(current)));
  if ('sha256' in original && 'sha256' in current) requireAzure(original.sha256 === current.sha256);
}

function azureObjectIdentity(value: AzureRecoveryObject): AzureRecoveryObject {
  validateAzureObject(value);
  // Captured content hashes are verified against bytes; SDK properties supply only storage identity.
  return {
    bucket: value.bucket,
    key: value.key,
    bytes: value.bytes,
    etag: value.etag,
    metadata: value.metadata,
    headers: value.headers,
    accessTier: value.accessTier
  };
}
