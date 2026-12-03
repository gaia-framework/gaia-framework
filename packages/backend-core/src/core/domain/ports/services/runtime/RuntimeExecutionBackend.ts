import type { RuntimeExecutionRequest, RuntimeExecutionResult } from '../../../models/runtime/RuntimeExecution.js';

export interface RuntimeExecutionBackend {
  execute(request: RuntimeExecutionRequest): Promise<RuntimeExecutionResult>;
  checkReadiness(): Promise<void>;
  reconcileStaleExecutions(): Promise<void>;
}
