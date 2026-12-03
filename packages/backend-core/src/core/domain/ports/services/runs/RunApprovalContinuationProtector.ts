import type {
  RunApprovalCheckpoint,
  RunApprovalJsonValue,
  RunApprovalProvider,
  RunApprovalProviderContinuationBinding,
} from "../../../models/runs/RunApproval.js";

export interface ProtectRunApprovalContinuationInput {
  checkpointId: string;
  runId: string;
  provider: RunApprovalProvider;
  binding: RunApprovalProviderContinuationBinding;
  continuationDelta: RunApprovalJsonValue[];
}

export interface UnprotectRunApprovalContinuationInput {
  checkpoint: RunApprovalCheckpoint;
  binding: RunApprovalProviderContinuationBinding;
}

export interface RunApprovalContinuationProtector {
  protect(input: ProtectRunApprovalContinuationInput): RunApprovalJsonValue[];
  unprotect(input: UnprotectRunApprovalContinuationInput): RunApprovalJsonValue[];
}
