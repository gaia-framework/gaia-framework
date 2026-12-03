import type {
  ApprovalAwareToolCallCoordinator,
  ApprovalContinuationCodec,
} from "../../../services/runs/ApprovalAwareToolCallCoordinator.js";
import type { LLMProvider } from "./LLMProvider.js";

export interface LLMProviderFactoryRuntime<
  TContinuation = unknown,
> {
  readonly toolCalls: ApprovalAwareToolCallCoordinator<TContinuation>;
}

export interface LLMProviderFactoryRegistration<
  TContinuation = unknown,
> {
  readonly id: string;
  readonly toolApprovals: {
    readonly continuationCodec: ApprovalContinuationCodec<TContinuation>;
  };
  readonly create: (
    runtime: LLMProviderFactoryRuntime<TContinuation>,
  ) => LLMProvider | Promise<LLMProvider>;
}
