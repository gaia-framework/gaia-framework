import type { Run } from '../../../domain/models/runs/Run.js';

export interface WorkChat {
  id: string;
  projectId: string | null;
  assistantId: string | null;
}
export type WorkRun = Pick<Run, 'id' | 'conversationId' | 'status' | 'statusDetail' | 'updatedAt'> & {
  title: string;
  sameCall: boolean;
};
export interface WorkRequest {
  projectId?: string;
  assistantId?: string;
  conversationId: string;
  runId?: string;
  completedSince?: Date;
}

// The caller receives a status projection, never a snapshot, prompt, answer or transcript.
export interface RunWorkReader {
  privateChats(owner: string, ids: string[]): Promise<WorkChat[]>;
  interactive(owner: string, request: WorkRequest): AsyncIterable<WorkRun[]>;
}
