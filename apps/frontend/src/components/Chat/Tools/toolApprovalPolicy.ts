import type { PendingRunApproval } from '@gaia-framework/browser-sdk';
import { isDeskPreparation } from '../../../utils/toolPresentation';
import { isMailTracking, mailTrackingPreview } from './mailTrackingPreview';
import { isCompleteGmailSendPreview } from '../gmailSendPreviewPolicy';
import { isCalendarMutationTool, isCompleteCalendarPreview } from '../calendarPreviewPolicy';
import { getPersonalMemoryPreview, isPersonalMemoryApproval } from '../personalMemoryPreviewPolicy';

function hasToolIdentity(value: unknown): value is PendingRunApproval['gatedToolCalls'][number] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;

  const call = value as Record<string, unknown>;

  return typeof call.toolName === 'string' && call.toolName.length > 0 && call.toolName === call.toolName.trim()
    && typeof call.providerCallId === 'string' && call.providerCallId.length > 0 && call.providerCallId === call.providerCallId.trim()
    && typeof call.summary === 'string';
}

export function reviewableTools(pendingApproval: PendingRunApproval) {
  const suppliedCalls: unknown[] = Array.isArray(pendingApproval.gatedToolCalls) ? pendingApproval.gatedToolCalls : [];
  const gatedToolCalls = suppliedCalls.filter(hasToolIdentity);
  const incompleteEnvelope = gatedToolCalls.length === 0 || gatedToolCalls.length !== suppliedCalls.length
    || new Set(gatedToolCalls.map(call => call.providerCallId)).size !== gatedToolCalls.length;
  const incompleteEmail = gatedToolCalls.some(call => (
    (call.toolName === 'gmail_send' || call.toolName === 'outlook_send') && (
      Boolean(call.displayArguments?.redactions.length)
      || !isCompleteGmailSendPreview(call.requestedPayloadPreview)
    )
  ));
  const incompleteCalendar = gatedToolCalls.some(call => (
    isCalendarMutationTool(call.toolName) && (Boolean(call.displayArguments?.redactions.length)
      || Boolean(call.displayArguments?.collapsed.length)
      || !isCompleteCalendarPreview(call.requestedPayloadPreview, call.toolName))
  ));
  const incompletePersonalMemory = gatedToolCalls.some(call =>
    isPersonalMemoryApproval(call) && !getPersonalMemoryPreview(call));
  const incompleteTracking = gatedToolCalls.some(call => isMailTracking(call.toolName) && !mailTrackingPreview(call));

  return {
    gatedToolCalls,
    incompleteEnvelope,
    canApprove: !gatedToolCalls.some(call => isDeskPreparation(call.toolName))
      && !incompleteEnvelope && !incompleteEmail && !incompleteCalendar && !incompletePersonalMemory && !incompleteTracking,
  };
}
