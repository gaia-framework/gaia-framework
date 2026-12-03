import type { Computer } from '../../../../../../shared/domain/models/workspaces/Computer.js';

/** Compute preparation is outside the database transaction; completion is revision-fenced. */
export interface ComputerComputeProvider {
  ensureReady(computer: Computer, operationId: string): Promise<void>;
  stop(computer: Computer, operationId: string): Promise<void>;
}
