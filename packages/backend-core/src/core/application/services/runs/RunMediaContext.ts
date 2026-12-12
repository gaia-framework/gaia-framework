import { createHash } from 'node:crypto';
import type { RunContextAdapter } from '../../../domain/ports/ai/llm/RunContextAdapter.js';
import type { RunContextMediaPart, RunMediaContextCodec } from '../../../domain/ports/ai/llm/RunMediaContextCodec.js';
import type { RunMediaArchiveRepository, ArchivedRunMedia } from '../../../domain/ports/repositories/runs/RunMediaArchiveRepository.js';
import type { ContentMediaService } from '../../../domain/ports/services/media/ContentMediaService.js';
import type { RetainedRunToolResult } from '../../../domain/services/runs/RunToolResultContext.js';
import type { RunExecutionAuthority } from '../../../domain/models/runs/RunExecutionSettings.js';
import type { RunApprovalJsonValue } from '../../../domain/models/runs/RunApproval.js';
import type { ResolvedMediaContentItem } from '../../../domain/models/messages/Message.js';
import { RunContextManagementError } from '../../../domain/errors/RunContextManagementError.js';
import type { MediaPageService } from '../../../domain/ports/services/media/MediaPageService.js';
import { RunRecoveryRequiredError } from '../../../domain/errors/RunRecoveryRequiredError.js';

interface Protection {
  protect(template: RunApprovalJsonValue): RunApprovalJsonValue[];
  unprotect(protectedTemplate: RunApprovalJsonValue[]): RunApprovalJsonValue;
}

/** Coordinates verified retrieval and eviction; it never changes saved conversation messages. */
export class RunMediaContext {
  constructor(
    private readonly archive: RunMediaArchiveRepository,
    private readonly media: ContentMediaService,
    private readonly authority: RunExecutionAuthority,
    private readonly userId: string,
    private readonly signal: AbortSignal,
    private readonly pages?: MediaPageService,
  ) {}

  async list(after?: string) {
    this.signal.throwIfAborted();

    const entries = await this.archive.list(this.authority.runId, after, 20);

    return {
      items: entries.map(entry => ({ reference: entry.id, type: entry.media.type })),
      nextCursor: entries.length === 20 ? entries.at(-1)!.id : null,
    };
  }

  async read(reference: string, pages?: readonly number[]): Promise<RunApprovalJsonValue> {
    this.signal.throwIfAborted();

    if (!/^[a-f0-9]{64}$/.test(reference)) return { error: 'media_unavailable' };

    const entry = await this.archive.get(this.authority.runId, reference);

    if (!entry) return { error: 'media_unavailable' };

    // Verify authorization and object availability now. The next request resolves
    // fresh bytes again; persisted tool output contains no expiring URL or media bytes.
    await this.resolveSelection(entry, pages);

    return {
      reference,
      ...(pages ? { pages: [...pages] } : {}),
      status: 'reopen_media',
      message: 'The selected original media will accompany the next model request.',
    };
  }

  async prepare<T>(input: readonly T[], adapter: RunContextAdapter<T>, protection: Protection,
    results: readonly RetainedRunToolResult[], appliedReads: readonly string[]) {
    const capability = adapter.mediaContext;

    if (!capability) return { items: [...input], appliedReads: [...appliedReads], retired: 0 };

    const { codec } = capability;
    const { items, readKeys } = await this.applyReads(input, codec, protection, results, appliedReads);

    if (capability.retirementAllowed !== true) {
      return { items, appliedReads: readKeys.length ? readKeys : [...appliedReads], retired: 0 };
    }

    const { pinned, history, recent: originalRecent } = capability.partition(items);
    const recent = await this.materializeRecent(originalRecent, codec, protection);
    const parts = codec.inspect(history);
    // Protect the complete latest exchanges, including newly retrieved attachments.
    // Retain at least four most recent media blocks across history and recent input.
    const keep = Math.max(0, 4 - codec.inspect(recent).length);
    const references = new Map<string, string>();
    const retained: T[] = [];

    // Resolve serially to preserve media order and bound decoded bytes in flight.
    for (const [index, part] of parts.entries()) {
      const archived = await this.retainPart(part, codec, protection, index >= parts.length - keep);

      if (!archived) continue;

      references.set(part.path, archived.reference);

      if (archived.item !== undefined) retained.push(archived.item);
    }

    return {
      items: [...pinned, ...codec.replace(history, references), ...retained, ...recent],
      appliedReads: readKeys.length ? readKeys : [...appliedReads],
      retired: references.size - retained.length,
    };
  }

  private async applyReads<T>(input: readonly T[], codec: RunMediaContextCodec<T>, protection: Protection,
    results: readonly RetainedRunToolResult[], appliedReads: readonly string[]) {
    const items = [...input];
    const readKeys: string[] = [];

    // Reopen tool reads in their original order; each must pass ownership checks.
    for (const result of results.filter(value => value.toolName === 'run_media_read')) {
      const key = `${result.reference.checkpointId}/${result.reference.providerCallId}`;

      readKeys.push(key);

      if (appliedReads.includes(key)) continue;

      const item = await this.reopenResult(result.value, codec, protection);

      if (item !== undefined) items.push(item);
    }

    return { items, readKeys };
  }

  private async reopenResult<T>(value: RunApprovalJsonValue, codec: RunMediaContextCodec<T>, protection: Protection): Promise<T | undefined> {
    if (!value || typeof value !== 'object' || Array.isArray(value) || value.status !== 'reopen_media'
      || typeof value.reference !== 'string') return undefined;

    const entry = await this.archive.get(this.authority.runId, value.reference);

    if (entry?.format !== codec.format) throw new RunContextManagementError('continuation_unavailable');

    const pages = Array.isArray(value.pages) && value.pages.every(page => typeof page === 'number')
      ? value.pages as number[] : undefined;
    const content = await this.resolveSelection(entry, pages);
    const label = pages ? `${entry.id} pages ${pages.join(',')}` : entry.id;

    return codec.reopen(protection.unprotect(entry.protectedTemplate), content, label);
  }

  private async retainPart<T>(part: RunContextMediaPart, codec: RunMediaContextCodec<T>, protection: Protection,
    retain: boolean): Promise<{ reference: string; item?: T } | undefined> {
    this.signal.throwIfAborted();

    try {
      const archived = await this.archivePart(part, codec, protection);

      return retain ? archived : { reference: archived.reference };
    } catch (error) {
      this.signal.throwIfAborted();

      if (error instanceof RunRecoveryRequiredError) throw error;

      // Failed persistence/reopen never authorizes eviction. Context management
      // still sees this media and can park an irreducible request.
      return undefined;
    }
  }

  private async archivePart<T>(part: RunContextMediaPart, codec: RunMediaContextCodec<T>, protection: Protection): Promise<{ reference: string; content: ResolvedMediaContentItem; item: T }> {
    const id = createHash('sha256').update(JSON.stringify([codec.format, part.template, part.content])).digest('hex');
    let entry = await this.archive.get(this.authority.runId, id);
    const existing = entry !== null;

    if (!entry) {
      const [stored] = await this.media.storeContentMedia([part.content], {
        userId: this.userId, runId: this.authority.runId, scope: 'execution/media-archive',
        requiresReference: true, abortSignal: this.signal,
      });

      if (!stored || !('mediaId' in stored)) throw new RunContextManagementError('continuation_unavailable');

      entry = { runId: this.authority.runId, id, format: codec.format, media: stored,
        protectedTemplate: protection.protect(part.template) };
    }

    // Verify ownership and native decoding once per preparation, before eviction.
    const content = await this.resolve(entry);
    const item = codec.reopen(protection.unprotect(entry.protectedTemplate), content, id);

    if (!existing) await this.archive.put(entry, this.authority);

    return { reference: id, content, item };
  }

  private async materializeRecent<T>(items: readonly T[], codec: RunMediaContextCodec<T>, protection: Protection): Promise<T[]> {
    const resolved = new Map<string, ResolvedMediaContentItem>();
    // Materialize one attachment at a time to bound storage and decoding pressure.
    for (const part of codec.inspect(items)) {
      this.signal.throwIfAborted();

      try {
        const archived = await this.archivePart(part, codec, protection);

        resolved.set(part.path, archived.content);
      } catch (error) {
        this.signal.throwIfAborted();

        if (error instanceof RunRecoveryRequiredError) throw error;
      }
    }
    // Working checkpoints contain stable bytes rather than expiring remote URLs;
    // archive references pin the originals independently of this active suffix.
    return codec.materialize(items, resolved);
  }

  private async resolve(entry: ArchivedRunMedia): Promise<ResolvedMediaContentItem> {
    this.signal.throwIfAborted();
    // Canonical ownership is rechecked, including after restart or media deletion.
    await this.media.storeContentMedia([entry.media], {
      userId: this.userId, runId: this.authority.runId, scope: 'execution/media-archive', abortSignal: this.signal,
    });

    const [resolved] = await this.media.resolveContentMedia([entry.media], 'model_input', this.userId);

    if (!resolved || !('url' in resolved) || resolved.url === undefined) throw new RunContextManagementError('continuation_unavailable');

    return resolved;
  }

  private async resolveSelection(entry: ArchivedRunMedia, pages?: readonly number[]): Promise<ResolvedMediaContentItem> {
    const content = await this.resolve(entry);

    if (!pages) return content;

    if (entry.media.type !== 'document' || !this.pages) throw new Error('PDF page selection is unavailable');

    return { ...content, url: await this.pages.selectPdfPages(String(content.url), pages, this.signal) };
  }
}
