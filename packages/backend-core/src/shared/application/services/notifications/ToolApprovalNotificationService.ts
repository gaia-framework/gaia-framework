export interface ToolApprovalNotificationInput {
  userId: string;
  conversationId: string;
  runId: string;
  approvalRequestId: string;
  summary?: string | null;
  gatedToolCalls?: Array<{
    toolName: string;
    displayName?: string | null;
  }>;
}

export interface ResolveToolApprovalNotificationInput {
  userId: string;
  approvalRequestId: string;
  decision: 'approved' | 'rejected' | 'cancelled' | 'expired';
}

export interface ToolApprovalNotificationService {
  notifyApprovalRequired(input: ToolApprovalNotificationInput): Promise<void>;
  resolveApprovalNotification(input: ResolveToolApprovalNotificationInput): Promise<void>;
}
