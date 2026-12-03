import { createHash } from 'node:crypto';
import { createReadStream, type Stats } from 'node:fs';
import { lstat, opendir, realpath } from 'node:fs/promises';
import { basename, extname, relative, resolve, sep } from 'node:path';
import { inject, injectable } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import { SafeMediaFileError, SafeMediaFilePolicy } from '../../../../../application/services/media/SafeMediaFilePolicy.js';
import type { MediaUploadService } from '../../../../../application/services/media/MediaUploadService.js';
import { RuntimeExecutionError, type RuntimeExecutionOutput } from '../../../../../domain/models/runtime/RuntimeExecution.js';
import type {
  PublishRuntimeOutputsInput,
  RuntimeOutputPublisher,
} from '../../../../../domain/ports/services/runtime/RuntimeOutputPublisher.js';
import CoreTypes from '../../../../di/types.js';

interface OutputCandidate {
  absolutePath: string;
  relativePath: string;
  size: number;
}

interface OutputCollectionState {
  candidates: OutputCandidate[];
  normalizedPaths: Set<string>;
  totalBytes: number;
}

const UNSAFE_FILE_NAME_CHARACTERS = new Set(['"', '\\', '/']);

@injectable()
export class RuntimeOutputPublisherImpl implements RuntimeOutputPublisher {
  private readonly formatPolicy = new SafeMediaFilePolicy();

  constructor(
    @inject(CoreTypes.MediaUploadService) private readonly mediaUploads: MediaUploadService,
    @inject(CoreTypes.ConfigService) private readonly config: ConfigService,
  ) {}

  async publish(input: PublishRuntimeOutputsInput): Promise<RuntimeExecutionOutput[]> {
    input.abortSignal?.throwIfAborted();
    const candidates = await this.collectCandidates(input.outputDirectory, input.abortSignal);
    if (candidates.length === 0) return [];
    if (!this.config.getBoolean('objectStorage.enabled')) {
      throw new RuntimeExecutionError('content_storage_unavailable', 'Runtime output storage is unavailable');
    }

    const outputs: RuntimeExecutionOutput[] = [];
    for (const candidate of candidates) {
      outputs.push(await this.publishCandidate(candidate, input));
    }
    return outputs;
  }

  private async collectCandidates(root: string, signal?: AbortSignal): Promise<OutputCandidate[]> {
    const rootRealPath = await realpath(root);
    const state: OutputCollectionState = { candidates: [], normalizedPaths: new Set(), totalBytes: 0 };
    await this.visitDirectory(rootRealPath, rootRealPath, 0, state, signal);
    return state.candidates.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  }

  private async publishCandidate(
    candidate: OutputCandidate,
    input: PublishRuntimeOutputsInput,
  ): Promise<RuntimeExecutionOutput> {
    input.abortSignal?.throwIfAborted();
    try {
      const format = await this.formatPolicy.validate(candidate.absolutePath, candidate.relativePath);
      const contentHash = await this.hash(candidate.absolutePath, input.abortSignal);
      const pathHash = createHash('sha256').update(candidate.relativePath).digest('hex');
      const fileName = this.safeFileName(basename(candidate.relativePath));
      const media = await this.mediaUploads.store({
        userId: input.userId,
        type: format.mediaType,
        mimeType: format.mimeType,
        stagedFile: { path: candidate.absolutePath, size: candidate.size },
        contentHash,
        extension: format.extension,
        path: `users/${input.userId}/runs/${input.runId}/runtime-outputs`,
        fileName: `${pathHash}-${contentHash}`,
        displayFileName: fileName,
        contentDisposition: ['document', 'file'].includes(format.mediaType)
          ? `attachment; filename="${fileName}"`
          : 'inline',
        origin: 'tool_output',
        referenceState: 'pending_reference',
        listedAt: new Date(),
        metadata: { runtimePath: candidate.relativePath },
        abortSignal: input.abortSignal,
      });
      return {
        type: media.type,
        mediaId: media.id,
        fileName: media.fileName,
        mimeType: media.mimeType,
        fileSize: media.fileSize,
      };
    } catch (cause) {
      throw this.publicationError(cause, input.abortSignal);
    }
  }

  private publicationError(cause: unknown, signal?: AbortSignal): unknown {
    if (cause instanceof RuntimeExecutionError) return cause;
    if (cause instanceof SafeMediaFileError) {
      return new RuntimeExecutionError(
        'runtime_output_invalid',
        'Runtime produced an unsupported or unsafe output',
        { cause },
      );
    }
    if (signal?.aborted) return signal.reason;
    return new RuntimeExecutionError('content_storage_unavailable', 'Runtime output could not be stored', {
      cause: cause instanceof Error ? cause : undefined,
    });
  }

  private async visitDirectory(
    rootRealPath: string,
    directory: string,
    depth: number,
    state: OutputCollectionState,
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted();
    if (depth > 8) throw new RuntimeExecutionError('runtime_output_invalid', 'Runtime output nesting is too deep');
    const handle = await opendir(directory);
    for await (const entry of handle) {
      signal?.throwIfAborted();
      const absolutePath = resolve(directory, entry.name);
      const info = await lstat(absolutePath);
      if (info.isSymbolicLink()) throw new RuntimeExecutionError('runtime_output_invalid', 'Runtime outputs cannot contain symbolic links');
      if (info.isDirectory()) {
        await this.visitDirectory(rootRealPath, absolutePath, depth + 1, state, signal);
      } else {
        await this.addCandidate(rootRealPath, absolutePath, info, state);
      }
    }
  }

  private async addCandidate(
    rootRealPath: string,
    absolutePath: string,
    info: Stats,
    state: OutputCollectionState,
  ): Promise<void> {
    if (!info.isFile()) throw new RuntimeExecutionError('runtime_output_invalid', 'Runtime outputs cannot contain special files');
    const candidateRealPath = await realpath(absolutePath);
    if (candidateRealPath !== rootRealPath && !candidateRealPath.startsWith(`${rootRealPath}${sep}`)) {
      throw new RuntimeExecutionError('runtime_output_invalid', 'Runtime output escaped its publication directory');
    }
    const relativePath = relative(rootRealPath, candidateRealPath).split(sep).join('/');
    if (!relativePath || relativePath.startsWith('../') || relativePath.includes('\0')) {
      throw new RuntimeExecutionError('runtime_output_invalid', 'Runtime output path is invalid');
    }
    const normalizedPath = relativePath.toLowerCase();
    if (state.normalizedPaths.has(normalizedPath)) {
      throw new RuntimeExecutionError('runtime_output_invalid', 'Runtime output paths must be unique');
    }
    if (info.size > this.maxFileBytes()) throw new RuntimeExecutionError('runtime_output_limit', 'Runtime output exceeds the per-file limit');
    state.totalBytes += info.size;
    if (state.totalBytes > this.maxTotalBytes()) throw new RuntimeExecutionError('runtime_output_limit', 'Runtime outputs exceed the total size limit');
    state.normalizedPaths.add(normalizedPath);
    state.candidates.push({ absolutePath: candidateRealPath, relativePath, size: info.size });
    if (state.candidates.length > this.maxFiles()) throw new RuntimeExecutionError('runtime_output_limit', 'Runtime produced too many files');
  }

  private async hash(filePath: string, signal?: AbortSignal): Promise<string> {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(filePath)) {
      signal?.throwIfAborted();
      hash.update(chunk as Buffer);
    }
    return hash.digest('hex');
  }

  private safeFileName(value: string): string {
    const extension = extname(value);
    const stem = Array.from(basename(value, extension))
      .map(character => {
        const code = character.codePointAt(0) ?? 0;
        return code <= 0x1f || code === 0x7f || UNSAFE_FILE_NAME_CHARACTERS.has(character) ? '-' : character;
      })
      .join('')
      .slice(0, 180 - extension.length);
    return `${stem || 'runtime-output'}${extension.toLowerCase()}`;
  }

  private maxFiles(): number { return this.config.getNumber('runtimeExecutor.outputs.maxFiles'); }
  private maxFileBytes(): number { return this.config.getNumber('runtimeExecutor.outputs.maxFileBytes'); }
  private maxTotalBytes(): number { return this.config.getNumber('runtimeExecutor.outputs.maxTotalBytes'); }
}
