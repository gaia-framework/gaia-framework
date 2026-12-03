import React from 'react';
import type { PendingRunApproval } from '@gaia-framework/browser-sdk';

export interface PendingConversationRun {
  conversationId: string;
  runId: string;
  createdAt: string;
  recoveryState: 'attached' | 'restoring' | 'detached';
  statusDetail?: 'cancelling' | null;
  pendingApproval?: PendingRunApproval | null;
}

interface RunActivityContextValue {
  pendingRuns: Map<string, PendingConversationRun>;
  registerPendingRun: (conversationId: string, runId: string) => void;
  markPendingRunCancelling: (conversationId: string, runId: string) => void;
  setPendingRunApproval: (conversationId: string, runId: string, approval: PendingRunApproval | null, options?: { expectedApprovalRequestId: string | null; recoveryState?: PendingConversationRun['recoveryState'] }) => void;
  clearPendingRun: (conversationId: string, options?: { runId?: string; expectedApprovalRequestId?: string | null }) => void;
  recoverPendingRun: (conversationId: string, runId: string) => Promise<void>;
  isConversationWaiting: (conversationId: string | null | undefined) => boolean;
}

export const RunActivityContext = React.createContext<RunActivityContextValue | undefined>(undefined);
