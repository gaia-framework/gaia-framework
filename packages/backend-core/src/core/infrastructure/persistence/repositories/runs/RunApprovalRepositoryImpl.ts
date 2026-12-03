import type { RunExecutionAuthority } from '../../../../domain/models/runs/RunExecutionSettings.js';
import type { RunToolResultListPosition } from '../../../../domain/models/runs/RunToolResultDiscovery.js';
import { inject, injectable } from "inversify";
import { RunApprovalRepository } from "../../../../domain/ports/repositories/runs/RunApprovalRepository.js";
import { RunApprovalCheckpoint, RunApprovalRequest, RunToolCallExecutionResult } from "../../../../domain/models/runs/RunApproval.js";
import { RunApprovalDao } from "../../dao/RunApprovalDao.js";
import CoreTypes from "../../../di/types.js";

@injectable()
export class RunApprovalRepositoryImpl implements RunApprovalRepository {
  assertVoiceChildApprovalAuthority(params: Parameters<RunApprovalRepository['assertVoiceChildApprovalAuthority']>[0]) {
    return this.runApprovalDao.assertVoiceChildApprovalAuthority(params);
  }
  getLatestCheckpointForRun(runId: string) {
    return this.runApprovalDao.getLatestCheckpointForRun(runId);
  }
  suspendCheckpointForVoiceContext(checkpointId: string, authority?: RunExecutionAuthority) {
    return this.runApprovalDao.suspendCheckpointForVoiceContext(checkpointId, authority);
  }

  createExecutionCheckpoint(checkpoint: RunApprovalCheckpoint, authority: RunExecutionAuthority, mediaReferences?: unknown) {
    return this.runApprovalDao.createExecutionCheckpoint(checkpoint, authority, mediaReferences);
  }

  createVoiceContextCheckpoint(checkpoint: RunApprovalCheckpoint, authority?: RunExecutionAuthority) {
    return this.runApprovalDao.createVoiceContextCheckpoint(checkpoint, authority);
  }

  deferCheckpointToolCalls(checkpointId: string, providerCallIds: string[], authority?: RunExecutionAuthority) {
    return this.runApprovalDao.deferCheckpointToolCalls(checkpointId, providerCallIds, authority);
  }

  constructor(
    @inject(CoreTypes.RunApprovalDao) private readonly runApprovalDao: RunApprovalDao,
  ) {}

  createApprovalWithCheckpoint(params: { request: RunApprovalRequest; checkpoint: RunApprovalCheckpoint; authority?: RunExecutionAuthority; mediaReferences?: unknown; }) {
    return this.runApprovalDao.createApprovalWithCheckpoint(params);
  }

  getRequestById(approvalRequestId: string) {
    return this.runApprovalDao.getRequestById(approvalRequestId);
  }

  getCheckpointById(checkpointId: string) {
    return this.runApprovalDao.getCheckpointById(checkpointId);
  }

  getPendingRequestForRun(runId: string) {
    return this.runApprovalDao.getPendingRequestForRun(runId);
  }

  getActiveCheckpointForRun(runId: string) {
    return this.runApprovalDao.getActiveCheckpointForRun(runId);
  }

  getRejectedToolNames(runId: string) {
    return this.runApprovalDao.getRejectedToolNames(runId);
  }

  getToolCallCheckpointsForRun(runId: string) {
    return this.runApprovalDao.getToolCallCheckpointsForRun(runId);
  }

  listOwnedToolResultCheckpoints(runId: string, userId: string, position?: RunToolResultListPosition) {
    return this.runApprovalDao.listOwnedToolResultCheckpoints(runId, userId, position);
  }

  findRequestForApprovalBatch(params: { runId: string; approvalBatchHash: string; }) {
    return this.runApprovalDao.findRequestForApprovalBatch(params);
  }

  markRequestDecided(params: Parameters<RunApprovalRepository['markRequestDecided']>[0]) {
    return this.runApprovalDao.markRequestDecided(params);
  }

  updateCheckpoint(checkpoint: RunApprovalCheckpoint, authority?: RunExecutionAuthority) {
    return this.runApprovalDao.updateCheckpoint(checkpoint, authority);
  }

  markCheckpointExecuting(checkpointId: string, authority?: RunExecutionAuthority) {
    return this.runApprovalDao.markCheckpointExecuting(checkpointId, authority);
  }

  markCheckpointConsumedAndClearContinuation(checkpointId: string, authority?: RunExecutionAuthority, retainContinuation?: boolean) {
    return this.runApprovalDao.markCheckpointConsumedAndClearContinuation(checkpointId, authority, retainContinuation);
  }

  cancelActiveCheckpointAndClearContinuation(runId: string, authority?: RunExecutionAuthority) {
    return authority
      ? this.runApprovalDao.cancelActiveCheckpointAndClearContinuation(runId, authority)
      : this.runApprovalDao.cancelActiveCheckpointAndClearContinuation(runId);
  }

  claimCheckpointToolCallsForExecution(checkpointId: string, providerCallIds: string[], authority?: RunExecutionAuthority) {
    return this.runApprovalDao.claimCheckpointToolCallsForExecution(checkpointId, providerCallIds, authority);
  }

  recordCheckpointToolCallResults(checkpointId: string, results: RunToolCallExecutionResult[], authority?: RunExecutionAuthority) {
    return this.runApprovalDao.recordCheckpointToolCallResults(checkpointId, results, authority);
  }
}
