import type { RuntimeExecutionOutput } from '../../../models/runtime/RuntimeExecution.js';

export interface PublishRuntimeOutputsInput {
  outputDirectory: string;
  userId: string;
  runId: string;
  abortSignal?: AbortSignal;
}

export interface RuntimeOutputPublisher {
  publish(input: PublishRuntimeOutputsInput): Promise<RuntimeExecutionOutput[]>;
}
