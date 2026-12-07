/** Owner-scoped authority over one already claimed exact tool call. */
export interface WorkflowToolApprovalAuthority {
  assertApprovedTool(
    operationId: string,
    userId: string,
    functionName: string,
    args: unknown,
    grantIdentity?: string,
  ): Promise<void>;
}

export const workflowToolApprovalAuthorityType = Symbol.for('WorkflowToolApprovalAuthority');
