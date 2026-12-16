import type { ChatContentItem } from '../types';
import { collectToolResultMedia } from './toolResultMedia';

export function isWorkspaceStart(item: ChatContentItem): boolean {
  return item.type === 'tool_invocation'
    && (item.functionName === 'workspace_run_start' || item.functionName === 'workspace_gui_run_start');
}

/** Only structured output from the actual start tool supplies a candidate; the API must still authorize it. */
export function startedWorkspaceId(item: ChatContentItem): string | undefined {
  if (!isWorkspaceStart(item) || item.type !== 'tool_invocation' || item.status !== 'completed') return;
  const display = item.displayResult;
  if (!display || typeof display !== 'object' || Array.isArray(display)) return;
  const value: unknown = (display as Record<string, unknown>).value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const result = value as Record<string, unknown>;
  if (result.status === 'running' && typeof result.runId === 'string'
    && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(result.runId)) return result.runId;
}

// Hiding diagnostics must not hide generated media or a required decision.
// Retain media invocation identity before completion so delayed outputs reconcile.
export function retainToolContent(item: ChatContentItem, showDetails = true): boolean {
  return (
    showDetails ||
    item.type !== 'tool_invocation' ||
    isWorkspaceStart(item) ||
    item.functionName === 'generate_image' ||
    item.functionName === 'edit_image' ||
    item.functionName === 'generate_video' ||
    item.functionName === 'generate_music' ||
    Boolean(item.pendingApproval)
  );
}

// Retention keeps live identity; visibility requires actual media or an approval.
export function hasRenderableToolContent(item: ChatContentItem, showDetails = true): boolean {
  if (showDetails || item.type !== 'tool_invocation' || item.pendingApproval) return true;
  if (item.status !== 'completed') return false;
  const media = collectToolResultMedia(item.displayResult);
  if (item.functionName === 'generate_music')
    return media.some((output) => output.type === 'audio');
  if (item.functionName === 'generate_video')
    return media.some((output) => output.type === 'video');
  return (
    (item.functionName === 'generate_image' || item.functionName === 'edit_image') &&
    media.some((output) => output.type === 'image')
  );
}
