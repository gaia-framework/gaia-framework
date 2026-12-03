import type { ActionEnvironment, ActionRequest, ActionResponse } from '@gaia-framework/action-executor-core';

/** Trusted command receipts depend on this narrow port, not on a workload's action registry. */
export interface WorkspaceActionTransport {
  handleMessage(request: ActionRequest, context: {
    env: ActionEnvironment;
    sendResp(response: ActionResponse): void;
  }): Promise<void>;
}
