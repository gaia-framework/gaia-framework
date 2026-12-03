/** Deployment-wide child assignment capacity, shared across all root Runs. */
export interface SubagentScheduling {
  maxConcurrent: number;
  maxConcurrentPerUser: number;
  userLimits: Record<string, number>;
}

export const defaultSubagentScheduling: SubagentScheduling = {
  maxConcurrent: 100,
  maxConcurrentPerUser: 20,
  userLimits: {},
};
