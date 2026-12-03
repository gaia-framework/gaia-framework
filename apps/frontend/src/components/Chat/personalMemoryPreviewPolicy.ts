import type { PendingRunApproval } from '@gaia-framework/browser-sdk';

type ApprovalCall = PendingRunApproval['gatedToolCalls'][number];

export function isPersonalMemoryApproval(call: ApprovalCall): boolean {
  return call.toolName === 'create_memory' && call.approvalCategory === 'personal_memory';
}

export function getPersonalMemoryPreview(call: ApprovalCall): { content: string } | null {
  if (call.displayArguments?.redactions?.length || call.displayArguments?.collapsed?.length) return null;

  const value = call.requestedPayloadPreview;
  return isCompletePersonalMemoryPreview(value) ? value : null;
}

function isCompletePersonalMemoryPreview(value: unknown): value is { content: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;

  const record = value as Record<string, unknown>;

  return Object.keys(record).length === 2 && record.destination === 'personal'
    && typeof record.content === 'string' && record.content.trim().length > 0;
}
