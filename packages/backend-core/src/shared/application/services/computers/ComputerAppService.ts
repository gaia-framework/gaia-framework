import type { Computer, ComputerLifecycleAction, ComputerPage, ComputerPageOptions } from '../../../domain/models/workspaces/Computer.js';
import type { WorkspaceRunPage } from '../../../domain/models/workspaces/WorkspaceRun.js';

export interface ComputerAppService {
  preferredComputerId?(userId: string, conversationId: string): Promise<string | undefined>;
  requiresDurableExecution?(computer: Computer): boolean;
  requiresDurableDefaultExecution?(): boolean;
  setPreference?(userId: string, computerId: string | null, conversationId?: string): Promise<void>;
  create(userId: string, input: { name: string; profileId?: string }): Promise<Computer>;
  inspect(userId: string, id: string): Promise<Computer>;
  list(userId: string, options?: ComputerPageOptions): Promise<ComputerPage>;
  listWorkspaces(userId: string, id: string, options?: ComputerPageOptions): Promise<WorkspaceRunPage>;
  resolveForAdmission(userId: string, id?: string, profileId?: string): Promise<Computer>;
  resolveForSelection?(userId: string, id: string): Promise<Computer>;
  prepareWorkspace?(userId: string, id: string, signal?: AbortSignal, requestingRunId?: string): Promise<Computer>;
  operate(userId: string, id: string, action: ComputerLifecycleAction, operationId: string): Promise<Computer | null>;
}
