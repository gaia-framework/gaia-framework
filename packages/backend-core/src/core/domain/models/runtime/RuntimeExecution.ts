import type { MediaType } from '../media/Media.js';

export const RUNTIME_TYPES = ['node', 'python', 'ubuntu'] as const;
export type RuntimeType = typeof RUNTIME_TYPES[number];

export interface RuntimeExecutionRequest {
  runtimeType: RuntimeType;
  input: string;
  userId: string;
  runId: string;
  abortSignal?: AbortSignal;
}

export interface RuntimeExecutionOutput {
  type: MediaType;
  mediaId: string;
  fileName: string;
  mimeType: string;
  fileSize: number;
}

export interface RuntimeExecutionResult {
  runtimeType: RuntimeType;
  exitCode: number;
  stdout: string;
  stderr?: string;
  outputs: RuntimeExecutionOutput[];
}

export type RuntimeExecutionErrorCode =
  | 'runtime_disabled' | 'runtime_unavailable' | 'runtime_invalid_request'
  | 'runtime_timeout' | 'runtime_cancelled' | 'runtime_resource_limit'
  | 'runtime_execution_failed' | 'runtime_output_invalid' | 'runtime_output_limit'
  | 'content_storage_unavailable' | 'runtime_cleanup_deferred';

export class RuntimeExecutionError extends Error {
  constructor(public readonly code: RuntimeExecutionErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'RuntimeExecutionError';
  }
}
