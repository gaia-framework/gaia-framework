import { createHash } from 'node:crypto';
import {
  validateFilesystemBucket,
  validateFilesystemKey
} from '../../../../../../core/infrastructure/services/storage/filesystem/FilesystemBlobLocation.js';
import { requirePrivateFile as requireBlob, RECOVERY_CAPTURE_LIMIT } from '../bundle/RecoveryPrivateFiles.js';

export const BLOB_OBJECT_LIMIT = 256;
export const BLOB_REFERENCE_LIMIT = 4096;
export const BLOB_DIRECTORY_LIMIT = 4096;
export const BLOB_OWNER_TABLES: Readonly<Record<string, readonly { table: string; column: string }[]>> = {
  message: [{ table: 'messages', column: 'id' }],
  run_snapshot: [{ table: 'run_execution_snapshots', column: 'runId' }],
  run_continuation: [{ table: 'run_continuations', column: 'runId' }],
  run_event: [{ table: 'run_events', column: 'id' }],
  run_approval: [
    { table: 'run_approval_checkpoints', column: 'id' },
    { table: 'run_approval_requests', column: 'id' }
  ],
  tool_invocation: [{ table: 'tool_invocations', column: 'id' }],
  connected_device_event: [{ table: 'connected_device_events', column: 'id' }],
  workspace_run: [{ table: 'workspace_runs', column: 'id' }],
  voice_recording: [
    { table: 'voice_recording_segments', column: 'id' },
    { table: 'voice_message_clips', column: 'id' }
  ],
  image_edit: [{ table: 'image_edit_operations', column: 'id' }]
};
export interface BlobObject {
  bucket: string;
  key: string;
  bytes?: number;
  sha256?: string;
}
export interface BlobCatalogRows {
  media: Record<string, unknown>[];
  references: Record<string, unknown>[];
  webhooks: Record<string, unknown>[];
}
export interface BlobReferenceCatalog {
  format: 'gaia-filesystem-blob-references';
  version: 1;
  webhookBucket: string;
  rows: BlobCatalogRows;
  objects: BlobObject[];
  referenceSha256: string;
}

/** Finite SQL inventories only. Overflow, ambiguous locations and non-final media REFUSE. */
export function makeBlobCatalog(input: BlobCatalogRows, webhookBucket: string): BlobReferenceCatalog {
  const rows = structuredClone(input);
  requireBlob(validateFilesystemBucket(webhookBucket) === webhookBucket);
  requireBlob(
    rows.media.length <= BLOB_OBJECT_LIMIT &&
      rows.references.length <= BLOB_REFERENCE_LIMIT &&
      rows.webhooks.length <= BLOB_REFERENCE_LIMIT
  );
  const media = new Map<string, Record<string, unknown>>(),
    objects = new Map<string, BlobObject>();
  for (const row of rows.media) {
    const id = blobIdentifier(row.id);
    requireBlob(!media.has(id));
    media.set(id, row);
    requireReadyMedia(row);
    const location = blobLocation(row.bucket, row.key);
    addObject(objects, { ...location, bytes: blobBytes(row.fileSize), sha256: blobSha(row.contentHash) });
  }
  validateMediaReferences(rows.references, media);
  for (const row of rows.webhooks) {
    blobIdentifier(row.id);
    blobIdentifier(row.provider);
    blobIdentifier(row.externalId);
    if (row.payloadRef === null) continue;
    const location = blobLocation(webhookBucket, row.payloadRef);
    requireBlob(location.key.startsWith('webhooks/'));
    addObject(objects, location);
  }
  requireBlob(objects.size <= BLOB_OBJECT_LIMIT);
  const ordered = [...objects.values()].sort((a, b) => compareText(blobObjectId(a), blobObjectId(b)));
  requireNonOverlappingObjects(ordered);
  const stableRows = orderedRows(rows);

  return {
    format: 'gaia-filesystem-blob-references',
    version: 1,
    webhookBucket,
    rows: stableRows,
    objects: ordered,
    referenceSha256: blobDigest({ webhookBucket, rows: stableRows })
  };
}

function requireNonOverlappingObjects(objects: BlobObject[]): void {
  const files = new Set(objects.map((object) => object.bucket + '/' + object.key));
  for (const object of objects) {
    const segments = [object.bucket, ...object.key.split('/')];
    segments.pop();
    while (segments.length > 0) {
      requireBlob(!files.has(segments.join('/')));
      segments.pop();
    }
  }
}

function requireReadyMedia(row: Record<string, unknown>): void {
  blobIdentifier(row.userId);
  requireBlob(row.status === 'ready');
  requireBlob(row.referenceState === 'independent' || row.referenceState === 'referenced');
  requireBlob(row.uploadLeaseToken === null && row.uploadLeaseExpiresAt === null);
}

function validateMediaReferences(rows: Record<string, unknown>[], media: Map<string, Record<string, unknown>>): void {
  const identities = new Set<string>(),
    referenced = new Set<string>();
  for (const row of rows) {
    const mediaId = blobIdentifier(row.mediaId),
      owner = blobIdentifier(row.ownerType);
    requireBlob(Object.hasOwn(BLOB_OWNER_TABLES, owner) && media.has(mediaId));
    blobIdentifier(row.ownerId);
    requireBlob(typeof row.contentPath === 'string' && row.contentPath.length <= 4096);
    blobSha(row.contentPathHash);
    const id = JSON.stringify([mediaId, owner, row.ownerId, row.contentPathHash]);
    requireBlob(!identities.has(id));
    identities.add(id);
    referenced.add(mediaId);
  }
  for (const [id, row] of media) if (row.referenceState === 'referenced') requireBlob(referenced.has(id));
}

function addObject(objects: Map<string, BlobObject>, next: BlobObject): void {
  const id = blobObjectId(next),
    before = objects.get(id);
  if (!before) {
    objects.set(id, next);
    return;
  }
  if (before.sha256 && next.sha256) requireBlob(before.sha256 === next.sha256 && before.bytes === next.bytes);
  if (next.sha256) objects.set(id, next);
}

function orderedRows(rows: BlobCatalogRows): BlobCatalogRows {
  const { media, references, webhooks } = rows;
  media.sort(compareRow);
  references.sort(compareRow);
  webhooks.sort(compareRow);
  return { media, references, webhooks };
}

function compareRow(a: Record<string, unknown>, b: Record<string, unknown>): number {
  return compareText(JSON.stringify(a), JSON.stringify(b));
}

/** ECMAScript UTF-16 order; independent of host locale, ICU and canonical-equivalence collation. */
function compareText(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

export function blobLocation(bucket: unknown, key: unknown): { bucket: string; key: string } {
  requireBlob(typeof bucket === 'string' && typeof key === 'string' && key.length <= 1024);
  requireBlob(
    validateFilesystemBucket(bucket) === bucket && validateFilesystemKey(key) === key && key.split('/').length <= 64
  );
  return { bucket, key };
}

export function blobObjectId(value: { bucket: string; key: string }): string {
  return JSON.stringify([value.bucket, value.key]);
}

export function blobIdentifier(value: unknown): string {
  requireBlob(typeof value === 'string' && value.length > 0 && value.length <= 256);
  requireBlob(
    [...value].every((character) => {
      const code = character.codePointAt(0)!;
      return code > 31 && code !== 127;
    })
  );
  return value;
}

export function blobSha(value: unknown): string {
  requireBlob(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value));
  return value;
}

export function blobBytes(value: unknown): number {
  requireBlob(typeof value === 'number' || typeof value === 'string');
  requireBlob(typeof value !== 'string' || /^(0|[1-9]\d*)$/.test(value));
  const bytes = Number(value);
  requireBlob(Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= RECOVERY_CAPTURE_LIMIT);
  return bytes;
}

export function blobDigest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
