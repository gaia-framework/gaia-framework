import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import type { BlobServiceClient, BlobClient, BlobItem, BlockBlobClient } from '@azure/storage-blob';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import {
  AZURE_OBJECT_BYTES,
  AZURE_TOTAL_BYTES,
  azureEndpoint,
  azureEtag,
  normalizeAzureMetadata,
  validateAzureHeaders,
  validateAzureProfile,
  validateAzureObject,
  sameAzureObject,
  type AzureRecoveryProfile,
  type AzureRecoveryObject,
  type AzureCapturedObject,
  type AzureRecoveryStore,
  type AzureRecoveryHeaders
} from './AzureBlobRecoveryProfile.js';
import { blobObjectId, BLOB_OBJECT_LIMIT } from '../catalog/FilesystemBlobCatalog.js';
import { requirePrivateFile as requireAzure } from '../bundle/RecoveryPrivateFiles.js';

type Properties = Awaited<ReturnType<BlobClient['getProperties']>>;
/** Explicitly supplied configured SDK client; no connection strings, ambient credentials,
 * ensure/adoption, container creation, deletion, key rotation or default registration.
 */
export class AzureBlobRecoveryStore implements AzureRecoveryStore {
  private readonly selected: AzureRecoveryProfile;

  constructor(
    private readonly client: BlobServiceClient,
    profile: AzureRecoveryProfile
  ) {
    this.selected = structuredClone(profile);
    validateAzureProfile(this.selected);
    this.assertClient();
  }

  get profile(): AzureRecoveryProfile {
    return structuredClone(this.selected);
  }

  async inventory(): Promise<AzureRecoveryObject[]> {
    this.assertClient();
    const found: AzureRecoveryObject[] = [];
    for (const container of this.selected.containers) {
      await this.assertContainer(container.name);
      const names = await this.names(container.name, BLOB_OBJECT_LIMIT - found.length);
      for (const key of names) found.push(await this.inspect(container.name, key));
      await this.assertContainer(container.name);
    }
    requireAzure(found.reduce((sum, item) => sum + item.bytes, 0) <= AZURE_TOTAL_BYTES);
    found.sort((a, b) => compareOrdinalStrings(blobObjectId(a), blobObjectId(b)));
    requireAzure(new Set(found.map(blobObjectId)).size === found.length);
    this.assertClient();
    return found;
  }

  async read(original: AzureRecoveryObject): Promise<Buffer> {
    validateAzureObject(original);
    await this.assertContainer(original.bucket);
    sameAzureObject(original, await this.inspect(original.bucket, original.key, original.etag));
    const blob = this.client.getContainerClient(original.bucket).getBlobClient(original.key);
    const response = await blob.download(0, undefined, {
      conditions: { ifMatch: original.etag },
      maxRetryRequests: 0,
      abortSignal: AbortSignal.timeout(30_000)
    });
    const stream = response.readableStreamBody;
    requireAzure(stream instanceof Readable);
    let bytes: Buffer;
    try {
      requireAzure(response.etag === original.etag && response.contentLength === original.bytes);
      bytes = await readBody(stream, original.bytes);
      if ('sha256' in original) requireAzure(createHash('sha256').update(bytes).digest('hex') === original.sha256);
    } finally {
      stream.destroy();
    }
    sameAzureObject(original, await this.inspect(original.bucket, original.key, original.etag));
    await this.assertContainer(original.bucket);
    return bytes;
  }

  async create(original: AzureCapturedObject, bytes: Buffer): Promise<AzureRecoveryObject> {
    validateAzureObject(original);
    requireAzure(bytes.length === original.bytes && bytes.length <= AZURE_OBJECT_BYTES);
    requireAzure(createHash('sha256').update(bytes).digest('hex') === original.sha256);
    await this.assertContainer(original.bucket);
    const blob = this.client.getContainerClient(original.bucket).getBlockBlobClient(original.key);
    // Single Put Blob: no client-side staged block transaction or conditional-adoption retry.
    const response = await blob.upload(bytes, bytes.length, {
      conditions: { ifNoneMatch: '*' },
      metadata: original.metadata,
      blobHTTPHeaders: uploadHeaders(original.headers),
      tier: original.accessTier,
      abortSignal: AbortSignal.timeout(30_000)
    });
    const etag = azureEtag(response.etag);
    const created = await this.inspect(original.bucket, original.key, etag);
    const current = await this.clearGeneratedMD5(blob, original, created);
    requireAzure(
      current.bytes === original.bytes &&
        JSON.stringify(current.metadata) === JSON.stringify(original.metadata) &&
        JSON.stringify(current.headers) === JSON.stringify(original.headers) &&
        current.accessTier === original.accessTier
    );
    await this.assertContainer(original.bucket);
    return current;
  }

  /** Only the object just CREATED by this call may undergo this exact-header transition.
   * Set Blob Properties clears omitted MD5; keep every other source header explicit.
   */
  private async clearGeneratedMD5(
    blob: BlockBlobClient,
    original: AzureCapturedObject,
    created: AzureRecoveryObject
  ): Promise<AzureRecoveryObject> {
    if (original.headers.contentMD5 !== undefined || created.headers.contentMD5 === undefined) return created;
    const headers = { ...created.headers };
    delete headers.contentMD5;
    requireAzure(
      created.bytes === original.bytes &&
        JSON.stringify(created.metadata) === JSON.stringify(original.metadata) &&
        JSON.stringify(headers) === JSON.stringify(original.headers) &&
        created.accessTier === original.accessTier
    );
    await this.assertContainer(original.bucket);
    sameAzureObject(created, await this.inspect(original.bucket, original.key, created.etag));
    const response = await blob.setHTTPHeaders(uploadHeaders(original.headers), {
      conditions: { ifMatch: created.etag },
      abortSignal: AbortSignal.timeout(30_000)
    });
    const etag = azureEtag(response.etag);
    requireAzure(etag !== created.etag);

    return this.inspect(original.bucket, original.key, etag);
  }

  private assertClient(): void {
    requireAzure(
      azureEndpoint(this.client.url) === this.selected.endpoint && this.client.accountName === this.selected.accountName
    );
  }

  private async assertContainer(name: string): Promise<void> {
    this.assertClient();
    const original = this.selected.containers.find((item) => item.name === name);
    requireAzure(original !== undefined);
    const current = await this.client
      .getContainerClient(name)
      .getProperties({ abortSignal: AbortSignal.timeout(30_000) });
    requireAzure(
      current.etag === original.etag && current.leaseStatus === 'unlocked' && current.leaseState === 'available'
    );
    requireAzure(
      current.blobPublicAccess === undefined && current.hasLegalHold !== true && current.hasImmutabilityPolicy !== true
    );
    this.assertClient();
  }

  private async names(bucket: string, maximum: number): Promise<string[]> {
    requireAzure(Number.isSafeInteger(maximum) && maximum >= 0 && maximum <= BLOB_OBJECT_LIMIT);
    const client = this.client.getContainerClient(bucket),
      names: string[] = [],
      markers = new Set<string>();
    const pages = client
      .listBlobsFlat({
        includeSnapshots: true,
        includeDeleted: true,
        includeCopy: true,
        includeUncommitedBlobs: true,
        includeVersions: true,
        includeDeletedWithVersions: true,
        includeTags: true,
        includeImmutabilityPolicy: true,
        includeLegalHold: true,
        abortSignal: AbortSignal.timeout(30_000)
      })
      .byPage({ maxPageSize: maximum + 1 });
    for await (const page of pages) {
      requireAzure(page.containerName === bucket && azureEndpoint(page.serviceEndpoint) === this.selected.endpoint);
      requireAzure(page.segment.blobItems.length <= maximum + 1);
      for (const item of page.segment.blobItems) {
        requireAzure(names.length < maximum && !names.includes(item.name));
        names.push(requireListedItem(item));
      }
      if (page.continuationToken) {
        requireAzure(page.segment.blobItems.length > 0 && !markers.has(page.continuationToken));
        markers.add(page.continuationToken);
      }
    }

    return names;
  }

  private async inspect(bucket: string, key: string, etag?: string): Promise<AzureRecoveryObject> {
    this.assertClient();
    const blob = this.client.getContainerClient(bucket).getBlockBlobClient(key);
    const properties = await blob.getProperties({
      conditions: etag === undefined ? undefined : { ifMatch: etag },
      abortSignal: AbortSignal.timeout(30_000)
    });
    requireSupported(properties);
    // Get Block List exposes lease conditions, not If-Match. Bracket it with
    // conditional properties; deployment exclusion must also cover Put Block writers.
    const blocks = await blob.getBlockList('uncommitted', { abortSignal: AbortSignal.timeout(30_000) });
    requireAzure((blocks.uncommittedBlocks?.length ?? 0) === 0);
    const after = await blob.getProperties({
      conditions: { ifMatch: azureEtag(properties.etag) },
      abortSignal: AbortSignal.timeout(30_000)
    });
    requireSupported(after);
    const original = propertiesObject(bucket, key, properties),
      current = propertiesObject(bucket, key, after);
    sameAzureObject(original, current);
    this.assertClient();
    return original;
  }
}

function requireListedItem(item: BlobItem): string {
  requireAzure(!item.deleted && !item.snapshot && !item.versionId);
  requireAzure(item.properties.blobType === 'BlockBlob' && item.properties.contentLength !== undefined);
  requireAzure(item.tags === undefined || Object.keys(item.tags).length === 0);
  return item.name;
}

async function readBody(stream: Readable, expected: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    for await (const chunk of stream) {
      requireAzure(Buffer.isBuffer(chunk));
      bytes += chunk.length;
      requireAzure(bytes <= expected && bytes <= AZURE_OBJECT_BYTES);
      chunks.push(chunk);
    }
    requireAzure(bytes === expected);
    return Buffer.concat(chunks, bytes);
  } finally {
    stream.destroy();
  }
}

function requireSupported(value: Properties): void {
  requireAzure(
    value.blobType === 'BlockBlob' && value.contentLength !== undefined && Number.isSafeInteger(value.contentLength)
  );
  requireAzure(value.leaseStatus === 'unlocked' && value.leaseState === 'available');
  requireAzure(value.copyStatus === undefined && value.archiveStatus === undefined && value.versionId === undefined);
  requireAzure(value.encryptionKeySha256 === undefined && value.encryptionScope === undefined);
  requireAzure(value.tagCount === undefined || value.tagCount === 0);
  requireAzure(value.legalHold !== true && value.immutabilityPolicyExpiresOn === undefined);
  requireAzure(value.accessTier === undefined || value.accessTier === 'Hot');
}

function addTier(object: AzureRecoveryObject, tier: string | undefined): AzureRecoveryObject {
  if (tier === undefined) return object;
  requireAzure(tier === 'Hot');
  return { ...object, accessTier: tier };
}

function propertiesObject(bucket: string, key: string, value: Properties): AzureRecoveryObject {
  const object = addTier(
    {
      bucket,
      key,
      bytes: Number(value.contentLength),
      etag: azureEtag(value.etag),
      metadata: normalizeAzureMetadata(value.metadata),
      headers: propertiesHeaders(value)
    },
    value.accessTier
  );
  validateAzureObject(object);
  return object;
}

function propertiesHeaders(value: Properties): AzureRecoveryHeaders {
  const result: AzureRecoveryHeaders = {};
  for (const name of [
    'contentType',
    'contentEncoding',
    'contentLanguage',
    'contentDisposition',
    'cacheControl'
  ] as const) {
    if (value[name] !== undefined) result[name] = value[name];
  }
  if (value.contentMD5 !== undefined) result.contentMD5 = Buffer.from(value.contentMD5).toString('base64');
  return validateAzureHeaders(result);
}

function uploadHeaders(value: AzureRecoveryHeaders) {
  return {
    blobContentType: value.contentType,
    blobContentEncoding: value.contentEncoding,
    blobContentLanguage: value.contentLanguage,
    blobContentDisposition: value.contentDisposition,
    blobCacheControl: value.cacheControl,
    blobContentMD5: value.contentMD5 === undefined ? undefined : Buffer.from(value.contentMD5, 'base64')
  };
}
