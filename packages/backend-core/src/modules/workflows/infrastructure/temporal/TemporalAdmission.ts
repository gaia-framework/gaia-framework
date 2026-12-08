import {
  defaultPayloadConverter,
  WorkflowExecutionAlreadyStartedError,
  WorkflowNotFoundError,
  type Client,
} from '@temporalio/client';

const retryWindowMs = 12 * 60 * 60 * 1000;
const workflowType = 'gaiaWorkflowV1';
const memoKey = 'gaiaAdmissionNonce';

function matchesPayload(
  payload: Parameters<typeof defaultPayloadConverter.fromPayload>[0] | null | undefined,
  expected: string | null,
): boolean {
  if (!payload || !expected) return false;
  try {
    return defaultPayloadConverter.fromPayload(payload) === expected;
  } catch {
    // An incompatible converter cannot establish the identity of this GAIA admission.
    return false;
  }
}

interface AdmissionReceipt {
  executionId: string;
  attemptedAt: string;
  admissionNonce: string | null;
}

/** Verify the immutable start event when the first start acknowledgement was lost. */
export class TemporalAdmission {
  constructor(
    private readonly client: Client,
    private readonly taskQueue: string,
  ) {}

  async start(receipt: AdmissionReceipt): Promise<string | null> {
    if (!receipt.admissionNonce) return null;
    const workflowId = 'gaia-' + receipt.executionId;
    if (Date.now() - Date.parse(receipt.attemptedAt) < retryWindowMs) {
      try {
        const started = await this.client.workflow.start(workflowType, {
          workflowId,
          args: [receipt.executionId],
          memo: { [memoKey]: receipt.admissionNonce },
          taskQueue: this.taskQueue,
          workflowIdReusePolicy: 'REJECT_DUPLICATE',
          workflowIdConflictPolicy: 'FAIL',
        });
        return started.firstExecutionRunId;
      } catch (error) {
        if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
      }
    }
    return this.recover(workflowId, receipt);
  }

  async recover(workflowId: string, receipt: AdmissionReceipt): Promise<string | null> {
    try {
      const { runId } = await this.client.workflow.getHandle(workflowId).describe();
      const start = await this.initialEvent(workflowId, runId);
      if (!start) return null;
      if (start.workflowType?.name !== workflowType || start.taskQueue?.name !== this.taskQueue) return null;
      const payload = start.memo?.fields?.[memoKey];
      const input = start.input?.payloads?.[0];
      if (!matchesPayload(payload, receipt.admissionNonce) || !matchesPayload(input, receipt.executionId)) return null;
      return runId;
    } catch (error) {
      if (error instanceof WorkflowNotFoundError) return null;
      throw error;
    }
  }

  private async initialEvent(workflowId: string, runId: string) {
    const page = await this.client.workflowService.getWorkflowExecutionHistory({
      namespace: this.client.options.namespace,
      execution: { workflowId, runId },
      maximumPageSize: 1,
    });
    const start = page.history?.events?.[0]?.workflowExecutionStartedEventAttributes;
    if (start?.originalExecutionRunId !== runId || start.firstExecutionRunId !== runId) return null;
    return start;
  }
}
