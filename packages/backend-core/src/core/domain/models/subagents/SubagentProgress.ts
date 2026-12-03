export interface SubagentReport {
  id: string;
  subagentId: string;
  childRunId: string;
  parentRunId: string;
  sequence: number;
  message: string;
  createdAt: Date;
}

export interface SubagentProgressLimits {
  maxReportsPerRun?: number | null;
  maxPendingReportsPerRun?: number;
  minIntervalMs: number;
}
