import { createHash } from 'node:crypto';
import { inject, injectable, optional } from 'inversify';
import type { Knex } from 'knex';
import { providerMediaType } from '../../../../domain/services/media/DurableMediaGuard.js';
import type { MetricsService } from '../../../../domain/ports/metrics/MetricsService.js';
import CoreTypes from '../../../di/types.js';

export type MediaReferenceOwnerType =
  | 'message'
  | 'run_snapshot'
  | 'run_continuation'
  | 'run_event'
  | 'run_approval'
  | 'tool_invocation'
  | 'connected_device_event'
  | 'workspace_run'
  | 'voice_recording'
  | 'image_edit';

// Image edit operations pin only their inputs while processing; completed output is Library media.

interface MediaReferenceCandidate {
  mediaId: string;
  contentPath: string;
  contentPathHash: string;
}

const MAX_DIAGNOSTIC_PATH_LENGTH = 2_048;
const DETACHED_INTERNAL_ORIGINS = ['tool_output', 'realtime_audio'] as const;

export interface MediaReferenceRecorder {
  /** False guarantees that addReferences has no work for this value. */
  hasReferences?(ownerType: MediaReferenceOwnerType, value: unknown): boolean;
  addReferences(
    transaction: Knex.Transaction,
    ownerType: MediaReferenceOwnerType,
    ownerId: string,
    value: unknown,
  ): Promise<void>;
  replaceReferences(
    transaction: Knex.Transaction,
    ownerType: MediaReferenceOwnerType,
    ownerId: string,
    value: unknown,
  ): Promise<void>;
  deleteReferences(
    transaction: Knex.Transaction,
    ownerType: MediaReferenceOwnerType,
    ownerId: string,
  ): Promise<void>;
  deleteReferencesForOwners(
    transaction: Knex.Transaction,
    ownerType: MediaReferenceOwnerType,
    ownerIds: string[],
  ): Promise<void>;
}

@injectable()
export class KnexMediaReferenceRecorder implements MediaReferenceRecorder {
  constructor(
    @inject(CoreTypes.MetricsService) @optional()
    private readonly metricsService?: MetricsService,
  ) {}

  hasReferences(ownerType: MediaReferenceOwnerType, value: unknown): boolean {
    return this.collectReferences(ownerType, value).length > 0;
  }

  async addReferences(
    transaction: Knex.Transaction,
    ownerType: MediaReferenceOwnerType,
    ownerId: string,
    value: unknown,
  ): Promise<void> {
    const references = this.collectReferences(ownerType, value);

    if (references.length === 0)
      return;

    const mediaIds = references.map(reference => reference.mediaId);
    const rows = await this.lockMediaRows(transaction, mediaIds);
    this.requireReadyMedia(rows, mediaIds);

    await this.insertReferences(transaction, ownerType, ownerId, references);
  }

  private async insertReferences(
    transaction: Knex.Transaction,
    ownerType: MediaReferenceOwnerType,
    ownerId: string,
    references: MediaReferenceCandidate[],
  ): Promise<void> {
    await transaction('media_references')
      .insert(references.map(reference => ({ ...reference, ownerType, ownerId })))
      .onConflict(['mediaId', 'ownerType', 'ownerId', 'contentPathHash'])
      .ignore();
    await transaction('media')
      .whereIn('id', [...new Set(references.map(reference => reference.mediaId))])
      .andWhere({ referenceState: 'pending_reference', status: 'ready' })
      .update({ referenceState: 'referenced', updatedAt: new Date() });

    this.metricsService?.incrementCounter('media_reference_attachment_total', references.length, {
      ownerType,
    });
  }

  private async lockMediaRows(
    transaction: Knex.Transaction,
    mediaIds: string[],
  ): Promise<Array<{ id: string; status: string }>> {
    const uniqueMediaIds = [...new Set(mediaIds)];

    if (uniqueMediaIds.length === 0)
      return [];

    let query = transaction('media')
      .select('id', 'status')
      .whereIn('id', uniqueMediaIds)
      .orderBy('id');

    if (!String(transaction.client.config.client).includes('sqlite'))
      query = query.forShare();

    return await query;
  }

  private requireReadyMedia(
    rows: Array<{ id: string; status: string }>,
    mediaIds: string[],
  ): void {
    const required = new Set(mediaIds);
    const ready = new Set(rows.filter(row => row.status === 'ready').map(row => String(row.id)));

    if ([...required].some(id => !ready.has(id))) {
      throw new Error('Canonical content references unavailable media');
    }
  }

  async replaceReferences(
    transaction: Knex.Transaction,
    ownerType: MediaReferenceOwnerType,
    ownerId: string,
    value: unknown,
  ): Promise<void> {
    const detachedMediaIds = await this.loadOwnerMediaIds(transaction, ownerType, ownerId);
    const references = this.collectReferences(ownerType, value);
    const newMediaIds = references.map(reference => reference.mediaId);
    const rows = await this.lockMediaRows(transaction, [...detachedMediaIds, ...newMediaIds]);
    this.requireReadyMedia(rows, newMediaIds);

    if (detachedMediaIds.length > 0)
      await transaction('media_references').where({ ownerType, ownerId }).del();

    if (references.length > 0) {
      await this.insertReferences(transaction, ownerType, ownerId, references);
    }

    await this.touchDetachedInternalMedia(transaction, detachedMediaIds);
  }

  async deleteReferences(
    transaction: Knex.Transaction,
    ownerType: MediaReferenceOwnerType,
    ownerId: string,
  ): Promise<void> {
    await this.deleteReferencesForOwners(transaction, ownerType, [ownerId]);
  }

  async deleteReferencesForOwners(
    transaction: Knex.Transaction,
    ownerType: MediaReferenceOwnerType,
    ownerIds: string[],
  ): Promise<void> {
    if (ownerIds.length === 0)
      return;

    const detachedMediaIds = await this.loadOwnerMediaIds(transaction, ownerType, ownerIds);

    await this.lockMediaRows(transaction, detachedMediaIds);
    await transaction('media_references').where({ ownerType }).whereIn('ownerId', ownerIds).del();
    await this.touchDetachedInternalMedia(transaction, detachedMediaIds);
  }

  private collectReferences(
    ownerType: MediaReferenceOwnerType,
    value: unknown,
  ): MediaReferenceCandidate[] {
    const references: MediaReferenceCandidate[] = [];
    this.visit(value, '$', '$', references);

    if (ownerType === 'message' && Array.isArray(value)) {
      value.forEach((item, index) => {
        if (item?.type === 'image' && typeof item.editMaskMediaId === 'string') {
          references.push(this.referenceCandidate(item.editMaskMediaId, `$[${index}].editMaskMediaId`));
        }
      });
    }
    if (ownerType === 'run_snapshot' && value && typeof value === 'object' && 'imageEditSelection' in value) {
      const selection = value.imageEditSelection;
      if (selection && typeof selection === 'object' && 'maskMediaId' in selection && typeof selection.maskMediaId === 'string') {
        references.push(this.referenceCandidate(selection.maskMediaId, '$.imageEditSelection.maskMediaId'));
      }
    }
    if (ownerType === 'connected_device_event') {
      this.collectConnectedDeviceEventReferences(value, references);
    }
    if (ownerType === 'workspace_run') {
      this.collectWorkspaceArtifactReferences(value, references);
    }

    return references;
  }

  private collectWorkspaceArtifactReferences(
    value: unknown,
    references: MediaReferenceCandidate[],
  ): void {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      return;

    const artifacts = (value as Record<string, unknown>).artifacts;

    if (!Array.isArray(artifacts))
      return;

    artifacts.forEach((artifact, index) => {
      if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact))
        return;

      const mediaId = (artifact as Record<string, unknown>).mediaId;

      if (typeof mediaId === 'string' && mediaId.trim()) {
        references.push(this.referenceCandidate(mediaId.trim(), `$.artifacts[${index}].mediaId`));
      }
    });
  }

  private collectConnectedDeviceEventReferences(
    value: unknown,
    references: MediaReferenceCandidate[],
  ): void {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      return;

    const payload = value as Record<string, unknown>;

    if (typeof payload.mediaId === 'string' && payload.mediaId.trim()) {
      references.push(this.referenceCandidate(payload.mediaId.trim(), '$.mediaId'));
    }
    if (Array.isArray(payload.mediaIds)) {
      payload.mediaIds.forEach((mediaId, index) => {
        if (typeof mediaId === 'string' && mediaId.trim()) {
          references.push(this.referenceCandidate(mediaId.trim(), `$.mediaIds[${index}]`));
        }
      });
    }
  }

  private referenceCandidate(mediaId: string, completePath: string): MediaReferenceCandidate {
    return {
      mediaId,
      contentPath: this.diagnosticPath(completePath),
      contentPathHash: createHash('sha256').update(completePath).digest('hex'),
    };
  }

  private visit(
    value: unknown,
    diagnosticPath: string,
    completePath: string,
    references: MediaReferenceCandidate[],
  ): void {
    if (Array.isArray(value)) {
      value.forEach((entry, index) => this.visit(
        entry,
        `${diagnosticPath}[${index}]`,
        `${completePath}[${index}]`,
        references,
      ));

      return;
    }

    if (!value || typeof value !== 'object')
      return;

    const candidate = value as Record<string, unknown>;

    if (
      (this.isMediaType(candidate.type) || providerMediaType(candidate))
      && typeof candidate.mediaId === 'string'
      && candidate.mediaId.trim()
    ) {
      references.push({
        ...this.referenceCandidate(candidate.mediaId, completePath),
        contentPath: this.diagnosticPath(diagnosticPath),
      });

      return;
    }
    if (typeof candidate.layerDocumentId === 'string' && Array.isArray(candidate.images)
        && typeof candidate.operationId === 'string') {
      references.push(this.referenceCandidate(candidate.layerDocumentId, completePath + '.layerDocumentId'));
    }

    for (const [key, entry] of Object.entries(candidate)) {
      this.visit(
        entry,
        `${diagnosticPath}.${this.safePathSegment(key)}`,
        `${completePath}[${JSON.stringify(key)}]`,
        references,
      );
    }
  }

  private isMediaType(value: unknown): boolean {
    return value === 'image' || value === 'audio' || value === 'video' || value === 'document'
      || value === 'file';
  }

  private safePathSegment(value: string): string {
    return value.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
  }

  private diagnosticPath(path: string): string {
    if (path.length <= MAX_DIAGNOSTIC_PATH_LENGTH)
      return path;

    const suffixLength = 256;

    return `${path.slice(0, MAX_DIAGNOSTIC_PATH_LENGTH - suffixLength - 3)}...${path.slice(-suffixLength)}`;
  }

  private async loadOwnerMediaIds(
    transaction: Knex.Transaction,
    ownerType: MediaReferenceOwnerType,
    ownerId: string | string[],
  ): Promise<string[]> {
    let query = transaction('media_references').distinct('mediaId').where({ ownerType });
    query = Array.isArray(ownerId) ? query.whereIn('ownerId', ownerId) : query.andWhere({ ownerId });
    const rows = await query;

    return rows.map(row => String(row.mediaId));
  }

  private async touchDetachedInternalMedia(
    transaction: Knex.Transaction,
    mediaIds: string[],
  ): Promise<void> {
    if (mediaIds.length === 0)
      return;

    const referencedRows = await transaction('media_references')
      .distinct('mediaId')
      .whereIn('mediaId', mediaIds);
    const stillReferenced = new Set(referencedRows.map(row => String(row.mediaId)));
    const detached = mediaIds.filter(id => !stillReferenced.has(id));

    if (detached.length === 0)
      return;

    await transaction('media')
      .whereIn('id', detached)
      .whereIn('origin', [...DETACHED_INTERNAL_ORIGINS])
      .whereNull('listedAt')
      .andWhere({ referenceState: 'referenced', status: 'ready' })
      .update({ updatedAt: new Date() });
  }
}
