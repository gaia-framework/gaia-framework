import type { WorkspaceRun } from '../../../../domain/models/workspaces/WorkspaceRun.js';

/** Internal read-only identity pin. No route, credential, input admission or handback authority is carried. */
export interface WorkspaceGuiMachineWaitIdentity {
  machineId: string; computerId: string; userId: string; assignmentGeneration: number; credentialEpoch: number;
  publicKeySha256: string; architecture: string; ensureOperationId: string; ensureRequestDigest: string;
}
export interface WorkspaceGuiWaitAuthority { run: WorkspaceRun; machine?: WorkspaceGuiMachineWaitIdentity }

export function sameWorkspaceGuiWaitAuthority(one: WorkspaceGuiWaitAuthority,two: WorkspaceGuiWaitAuthority): boolean {
  const fields = ({ run,machine }: WorkspaceGuiWaitAuthority) => [run.id,run.userId,run.parentRunId,run.conversationId,run.generation,
    run.gui,run.durable,run.status,run.computerId,run.runnerId,run.runnerProvider,run.placement?.provider,run.placement?.profileId,
    run.placement?.profileRevision,machine?.machineId,machine?.computerId,machine?.userId,machine?.assignmentGeneration,
    machine?.credentialEpoch,machine?.publicKeySha256,machine?.architecture,machine?.ensureOperationId,machine?.ensureRequestDigest];
  return JSON.stringify(fields(one)) === JSON.stringify(fields(two));
}
