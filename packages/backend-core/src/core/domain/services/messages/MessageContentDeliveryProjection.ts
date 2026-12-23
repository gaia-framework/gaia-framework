import { restoreReasoningIdentities } from '../../models/messages/ContentItemGuards.js';
import { projectApprovalPreviewEnvelopeForDelivery } from '../runs/RunApprovalDeliveryProjection.js';
import type { ContentItem, ToolInvocationDisplayValue } from '../../models/messages/Message.js';
import { projectWorkspaceGuiDisplayResult } from '../tools/WorkspaceGuiToolResultProjection.js';

/** Outbound presentation only; never persist this projection as canonical content. */
export function projectMessageContentForDelivery(content: readonly ContentItem[]): ContentItem[] {
  return projectDisplayItemsForDelivery(content) as ContentItem[];
}

export function projectDisplayItemsForDelivery(content: readonly unknown[]): unknown[] {
  return restoreReasoningIdentities(content).map(projectToolInvocationForDelivery);
}

/** The untyped event boundary accepts only a named tool-invocation display envelope. */
export function projectToolInvocationForDelivery(item: unknown): unknown {
  if (!isRecord(item) || item.type !== 'tool_invocation' || typeof item.functionName !== 'string') return item;
  const display = readDisplay(item.displayResult);
  const displayResult = projectWorkspaceGuiDisplayResult(
    item.functionName, item.status === 'completed' ? 'completed' : 'failed', display,
  );
  return projectInvocationApproval(displayResult === display ? item : { ...item, displayResult });
}

function projectInvocationApproval(item: Record<string, unknown>): Record<string, unknown> {
  const pendingApproval = projectApprovalPreviewEnvelopeForDelivery(item.pendingApproval);
  return pendingApproval === item.pendingApproval ? item : { ...item, pendingApproval };
}

function readDisplay(value: unknown): ToolInvocationDisplayValue | undefined {
  if (value === undefined) return undefined;
  return isRecord(value) && 'value' in value ? value as unknown as ToolInvocationDisplayValue : { value };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
