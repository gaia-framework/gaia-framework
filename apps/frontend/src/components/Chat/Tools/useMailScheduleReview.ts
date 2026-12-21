import { useCallback, useState } from 'react';
import type { PendingRunApproval } from '@gaia-framework/browser-sdk';
import { mailTrackingPreview } from './mailTrackingPreview';

type Call = PendingRunApproval['gatedToolCalls'][number];

function cancellationKey(approval: PendingRunApproval, call: Call) {
  if (call?.toolName !== 'cancel_mail_tracking') return;
  const target = mailTrackingPreview(call)?.stop;
  if (target) return JSON.stringify([approval.approvalRequestId, call.providerCallId, target.briefing, target.id]);
}

// Only a mounted, successfully resolved preview can unlock its own cancellation.
// Voice puts the decision in a separate footer, so it shares the same gate as chat.
export function useMailScheduleReview(approval?: PendingRunApproval | null) {
  const [verified, setVerified] = useState<Set<string>>(() => new Set());
  const confirm = useCallback((key: string) => {
    setVerified(previous => new Set(previous).add(key));
    return () => setVerified(previous => {
      const next = new Set(previous);
      next.delete(key);
      return next;
    });
  }, []);
  const calls = Array.isArray(approval?.gatedToolCalls) ? approval.gatedToolCalls : [];
  const keyFor = (call: Call) => approval ? cancellationKey(approval, call) : undefined;
  const ready = calls.every(call => call?.toolName !== 'cancel_mail_tracking' || verified.has(keyFor(call) ?? ''));

  return { ready, keyFor, confirm };
}

export type MailScheduleReview = ReturnType<typeof useMailScheduleReview>;
