import { inject, injectable, optional } from "inversify"
import { ConfigService } from "@gaia-framework/config";
import { ACIRuntimeExecutor } from "./executors/ACIRuntimeExecutor.js";
import { DockerRuntimeExecutor } from "./executors/DockerRuntimeExecutor.js";
import CoreTypes from "../../../../di/types.js";
import type { ToolExecutionContext } from "../../../../../domain/models/tools/ToolExecutionContext.js";
import {
  RUNTIME_TYPES,
  RuntimeExecutionError,
  type RuntimeExecutionResult,
  type RuntimeType,
} from '../../../../../domain/models/runtime/RuntimeExecution.js';
import type { MetricsService } from '../../../../../domain/ports/metrics/MetricsService.js';

@injectable()
export class RuntimeExecutorService {
  constructor(
    @inject(CoreTypes.ACIRuntimeExecutor) private readonly aciRuntimeExecutor: ACIRuntimeExecutor,
    @inject(CoreTypes.DockerRuntimeExecutor) private readonly dockerRuntimeExecutor: DockerRuntimeExecutor,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    @inject(CoreTypes.MetricsService) @optional() private readonly metrics?: MetricsService,
  ) {

  }

  async execute(params: { runtimeType: string, input: string }, context?: ToolExecutionContext): Promise<RuntimeExecutionResult> {
    if (!this.configService.getBoolean('runtimeExecutor.enabled')) {
      throw new RuntimeExecutionError('runtime_disabled', 'Runtime execution is disabled');
    }
    if (!RUNTIME_TYPES.includes(params.runtimeType as RuntimeType)
      || typeof params.input !== 'string'
      || params.input.length === 0
      || params.input.includes('\0')
      || Buffer.byteLength(params.input, 'utf8') > this.configService.getNumber('runtimeExecutor.maxInputBytes')) {
      throw new RuntimeExecutionError('runtime_invalid_request', 'Runtime execution request is invalid');
    }
    if (!context?.userId || !context.runId) {
      throw new RuntimeExecutionError('runtime_invalid_request', 'Runtime execution requires an authenticated Run');
    }

    const request = {
      runtimeType: params.runtimeType as RuntimeType,
      input: params.input,
      userId: context.userId,
      runId: context.runId,
      abortSignal: context.abortSignal,
    };
    const mode = this.configService.getString('runtimeExecutor.mode');
    const startedAt = Date.now();
    try {
      const backend = this.backend(mode);
      const result = await backend.execute(request);
      this.metrics?.incrementCounter('runtime_execution_total', 1, { mode, runtimeType: request.runtimeType, outcome: result.exitCode === 0 ? 'completed' : 'nonzero_exit' });
      this.metrics?.recordHistogram('runtime_execution_duration_ms', Date.now() - startedAt, { mode, runtimeType: request.runtimeType });
      this.metrics?.recordHistogram('runtime_execution_output_count', result.outputs.length, { mode, runtimeType: request.runtimeType });
      return result;
    } catch (cause) {
      const outcome = cause instanceof RuntimeExecutionError ? cause.code : 'runtime_execution_failed';
      this.metrics?.incrementCounter('runtime_execution_total', 1, { mode, runtimeType: request.runtimeType, outcome });
      this.metrics?.recordHistogram('runtime_execution_duration_ms', Date.now() - startedAt, { mode, runtimeType: request.runtimeType });
      throw cause;
    }
  }

  private backend(mode: string) {
    if (mode === 'aci') return this.aciRuntimeExecutor;
    if (mode === 'docker') return this.dockerRuntimeExecutor;
    throw new RuntimeExecutionError('runtime_unavailable', 'Runtime execution backend is unavailable');
  }
}
