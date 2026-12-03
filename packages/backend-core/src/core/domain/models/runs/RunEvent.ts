export interface RunEvent {
  id: string;
  runId: string;
  sequence: number;
  type: string;
  payload: unknown;
  createdAt: Date;
}