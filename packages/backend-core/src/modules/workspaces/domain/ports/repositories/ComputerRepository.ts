import type { Computer, ComputerLifecycleAction, ComputerOperation, ComputerPage, ComputerPageOptions, ComputerStatus } from '../../../../../shared/domain/models/workspaces/Computer.js';
import type { WorkspaceRun } from '../../../../../shared/domain/models/workspaces/WorkspaceRun.js';

export interface ComputerRepository {
  preferences(userId: string, conversationId?: string): Promise<Pick<ComputerPage, 'defaultComputerId' | 'conversationComputerId'>>;
  setPreference(userId: string, computerId: string | null, conversationId?: string): Promise<void>;
  create(computer: Computer): Promise<Computer>;
  ensureDefault(computer: Computer): Promise<Computer>;
  findOwned(id: string, userId: string, includeExecutionAvailability?: boolean): Promise<Computer | null>;
  listOwned(userId: string, options?: ComputerPageOptions): Promise<ComputerPage>;
  listUnplaced(userId: string): Promise<Array<Pick<WorkspaceRun, 'id' | 'runnerProvider' | 'placement'>>>;
  bindExisting(computer: Computer, workspaceIds: string[]): Promise<void>;
  beginOperation(input: { id: string; computerId: string; userId: string; action: ComputerLifecycleAction; requestDigest: string },
    hostedStop?: { idleBefore?: Date }): Promise<ComputerOperation>;
  requestHostedStart(userId: string, computerId: string, runId: string): Promise<void>;
  finishOperation(operation: ComputerOperation, status: ComputerStatus): Promise<Computer>;
  failOperation(operation: ComputerOperation): Promise<void>;
}
