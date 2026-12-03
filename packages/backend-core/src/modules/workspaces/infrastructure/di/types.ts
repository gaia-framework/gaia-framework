import { SharedTypes } from '../../../../shared/di/types.js';

export const WorkspaceTypes = {
  DurableWorkspaceRepository: Symbol.for('DurableWorkspaceRepository'),
  DurableWorkspaceService: Symbol.for('DurableWorkspaceService'),
  WorkspaceCommandRecoveryService: Symbol.for('WorkspaceCommandRecoveryService'),
  WorkspaceGuiControlRepository: Symbol.for('WorkspaceGuiControlRepository'),
  WorkspaceGuiTerminalReceiptReader: Symbol.for('WorkspaceGuiTerminalReceiptReader'),
  WorkspaceLifecycleController: Symbol.for('WorkspaceLifecycleController'),
  WorkspaceReconciliationMaintenanceTask: Symbol.for('WorkspaceReconciliationMaintenanceTask'),
  WorkspacesRouter: Symbol.for('WorkspacesRouter'),
  WorkspacesController: Symbol.for('WorkspacesController'),
  WorkspaceRunAppService: SharedTypes.WorkspaceRunAppService,
  WorkspaceRunRepository: Symbol.for('WorkspaceRunRepository'),
  WorkspaceRunDao: Symbol.for('WorkspaceRunDao'),
  WorkspaceRunnerProviderService: Symbol.for('WorkspaceRunnerProviderService'),
  WorkspaceExecutionProfiles: Symbol.for('WorkspaceExecutionProfiles'),
  ComputerRepository: Symbol.for('ComputerRepository'),
  ComputerAppService: SharedTypes.ComputerAppService,
  ComputerComputeProvider: Symbol.for('ComputerComputeProvider'),
  WorkspaceGitCredentialAppService: Symbol.for('WorkspaceGitCredentialAppService'),
  WorkspaceGitCommitPolicyAppService: Symbol.for('WorkspaceGitCommitPolicyAppService'),
  WorkspaceArtifactAppService: Symbol.for('WorkspaceArtifactAppService'),
}
