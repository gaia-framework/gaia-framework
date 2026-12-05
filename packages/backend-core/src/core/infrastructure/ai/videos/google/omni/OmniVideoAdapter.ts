import type { GoogleGenAiConnection } from '../../../google/GoogleGenAiConnection.js';
import { Worker } from 'node:worker_threads';
import type { GenerateVideoParams } from '../../../../../domain/ports/ai/videos/VideoGenerationProvider.js';
import {
  OMNI_VIDEO_DEADLINE_MS,
  VideoGenerationFailure,
  throwIfVideoAborted,
} from '../../../../../domain/models/videos/VideoGenerationRequest.js';
import { ensureOmniValidationReady, validateOmniBytes } from './OmniVideoOutput.js';
import { omniOutputByteLimit } from './OmniVideoProtocol.js';

export class OmniVideoAdapter {
  constructor(
    private readonly executor?: (
      connection: GoogleGenAiConnection,
      params: GenerateVideoParams,
      signal: AbortSignal,
      deadline: AbortSignal,
      maximumBytes: number,
    ) => Promise<Uint8Array>,
    private readonly checkValidationReadiness = ensureOmniValidationReady,
    private readonly storageLimit: () => number | undefined = () => undefined,
  ) {}

  async generate(connection: GoogleGenAiConnection, params: GenerateVideoParams): Promise<Uint8Array> {
    this.validateExecution(connection, params.userId);
    const maximumBytes = omniOutputByteLimit(this.storageLimit());
    const deadline = AbortSignal.timeout(OMNI_VIDEO_DEADLINE_MS);
    const signal = params.abortSignal ? AbortSignal.any([params.abortSignal, deadline]) : deadline;
    throwIfVideoAborted(signal);
    let executionStarted = false;

    try {
      await this.checkValidationReadiness(signal);
      throwIfVideoAborted(signal);
      executionStarted = true;

      const bytes = await (this.executor ?? this.request.bind(this))(
        connection,
        params,
        signal,
        deadline,
        maximumBytes,
      );

      throwIfVideoAborted(signal, true);
      await validateOmniBytes(bytes, { ...params, abortSignal: signal }, undefined, maximumBytes);

      return bytes;
    } catch (error) {
      throwIfVideoAborted(signal, executionStarted);

      throw error;
    }
  }

  private validateExecution(connection: GoogleGenAiConnection, user?: string): void {
    if (!user) {
      throw new VideoGenerationFailure(
        'video_auth_required',
        401,
        'Video generation requires an authenticated user.',
      );
    }

    if (connection.kind === 'developer' && !connection.apiKey) {
      throw new VideoGenerationFailure(
        'video_not_configured',
        503,
        'Google video generation is not configured.',
      );
    }
  }

  private request(
    connection: GoogleGenAiConnection,
    params: GenerateVideoParams,
    signal: AbortSignal,
    _deadline: AbortSignal,
    maximumBytes: number,
  ): Promise<Uint8Array> {
    const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
    const worker = new Worker(new URL(`./OmniVideoWorker.${extension}`, import.meta.url), {
      workerData: { connection, params: { ...params, abortSignal: undefined }, maximumBytes },
    });

    return new Promise((resolve, reject) => {
      const cleanup = () => {
        signal.removeEventListener('abort', abort);
        void worker.terminate();
      };
      const abort = () => {
        cleanup();

        try {
          throwIfVideoAborted(signal, true);
        } catch (error) {
          reject(error);
        }
      };
      worker.once(
        'message',
        (result: {
          bytes?: Uint8Array;
          failure?: { code: string; status: number; message: string; uncertain: boolean };
        }) => {
          cleanup();

          if (result.failure) {
            reject(
              new VideoGenerationFailure(
                result.failure.code,
                result.failure.status,
                result.failure.message,
                result.failure.uncertain,
              ),
            );
          } else if (result.bytes) {
            resolve(result.bytes);
          } else {
            reject(
              new VideoGenerationFailure(
                'video_invalid_output',
                502,
                'The video provider returned no video.',
                true,
              ),
            );
          }
        },
      );
      worker.once('error', () => {
        cleanup();
        reject(
          new VideoGenerationFailure(
            'video_provider_failed',
            502,
            'Video generation failed.',
            true,
          ),
        );
      });
      worker.once('exit', () => {
        cleanup();
        reject(
          new VideoGenerationFailure(
            'video_provider_failed',
            502,
            'Video generation stopped unexpectedly.',
            true,
          ),
        );
      });
      signal.addEventListener('abort', abort, { once: true });

      if (signal.aborted) {
        abort();
      }
    });
  }
}
