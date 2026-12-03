import { RunApprovalCompletedToolCall, RunApprovalCheckpoint, RunApprovalJsonValue } from "../../../../../../../domain/models/runs/RunApproval.js";
import { RunApprovalService } from "../../../../../../../domain/services/runs/RunApprovalService.js";
import { DefaultToolExecutor } from "../../../../../tools/executors/DefaultToolExecutor.js";
import {
  formatOpenAIResponsesFunctionCallOutput,
} from "../OpenAIResponsesToolOutputFormatter.js";
import { ResponseInputItem } from "openai/resources/responses/responses.js";
import { ToolExecutionContext } from "../../../../../../../domain/models/tools/ToolExecutionContext.js";
import { ApprovalCheckpointToolExecutionCoordinator } from "../../../../../../services/runs/approval/ApprovalCheckpointToolExecutionCoordinator.js";

export type OpenAIResponsesFunctionCallOutput = ResponseInputItem.FunctionCallOutput;

export type CheckpointToolOutputResolution = {
  providerCallId: string;
  status: 'succeeded' | 'failed' | 'skipped';
  output: RunApprovalJsonValue;
};

interface OpenAIApprovalToolExecutionServiceParams {
  runApprovalService: RunApprovalService;
  toolExecutor: DefaultToolExecutor;
  toRunApprovalJsonValue: (value: unknown) => RunApprovalJsonValue;
  throwIfAborted?: () => void;
  abortSignal?: AbortSignal | null;
}

interface CheckpointToolExecutionParams {
  checkpoint: RunApprovalCheckpoint;
  context: ToolExecutionContext;
}

export class OpenAIApprovalToolExecutionService {
  private readonly executionCoordinator: ApprovalCheckpointToolExecutionCoordinator;

  constructor(private readonly params: OpenAIApprovalToolExecutionServiceParams) {
    this.executionCoordinator = new ApprovalCheckpointToolExecutionCoordinator(
      params.runApprovalService,
      params.toolExecutor,
      params.abortSignal,
      params.toRunApprovalJsonValue,
    );
  }

  async executePendingSafeToolCalls(params: CheckpointToolExecutionParams): Promise<RunApprovalCheckpoint> {
    return this.executionCoordinator.executePendingSafeToolCalls(
      params.checkpoint,
      params.context,
    );
  }

  async resolveCheckpointedToolOutputs(params: CheckpointToolExecutionParams): Promise<OpenAIResponsesFunctionCallOutput[]> {
    const resolution = await this.executionCoordinator.resolveCheckpointToolCalls(
      params.checkpoint,
      params.context,
    );
    return resolution.results.map(result => this.formatOpenAIResponsesToolOutput({
      providerCallId: result.providerCallId,
      status: result.executionStatus,
      output: result.output ?? result.error ?? null,
    }));
  }

  buildCompletedToolCalls(checkpoint: RunApprovalCheckpoint): RunApprovalCompletedToolCall[] {
    return this.params.runApprovalService.buildCompletedToolCalls(checkpoint);
  }

  private formatOpenAIResponsesToolOutput(result: CheckpointToolOutputResolution): OpenAIResponsesFunctionCallOutput {
    return {
      type: "function_call_output",
      call_id: result.providerCallId,
      output: formatOpenAIResponsesFunctionCallOutput(result.output),
    };
  }
}
