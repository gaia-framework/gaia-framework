export interface WorkflowTerminalReceipt {
  schema: 1;
  executionId: string;
  version: number;
  status: 'completed' | 'failed' | 'cancelled';
  stepId: string;
  nodeId: string;
  resultHash: string;
}

export function isTerminalReceipt(value: unknown): value is WorkflowTerminalReceipt {
  if (!value || typeof value !== 'object') return false;
  const r = value as Partial<WorkflowTerminalReceipt>;
  return (
    r.schema === 1 &&
    typeof r.executionId === 'string' &&
    Number.isSafeInteger(r.version) &&
    ['completed', 'failed', 'cancelled'].includes(String(r.status)) &&
    typeof r.stepId === 'string' &&
    typeof r.nodeId === 'string' &&
    /^[a-f0-9]{64}$/.test(String(r.resultHash))
  );
}
