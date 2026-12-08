export interface WorkflowPageQuery {
  limit?: number;
  cursor?: string;
  status?: string;
  projectId?: string;
  search?: string;
}
export interface ExecutionPageQuery extends Omit<WorkflowPageQuery, 'search'> {
  workflowId?: string;
  since?: string;
  until?: string;
  parentExecutionId?: string;
}
export interface WorkflowPage<T> {
  items: T[];
  nextCursor: string | null;
}
