import type { ChatContentItem } from '../types';
import type { ToolInfo } from '@gaia-framework/browser-sdk';
import { collectToolResultMedia } from './toolResultMedia';
import { isCodeChatTool } from './codeChatTools';

export function isDeskPreparation(name?: string) {
  return name === 'prepare_desk_item' || name === 'prepare_desk_mail' || name === 'prepare_desk_action';
}

export function isDeskId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
}

/** A tool result is a pointer only. The desk always retrieves the owner's latest revision. */
export function deskReviewId(item: ChatContentItem): string | undefined {
  if (item.type !== 'tool_invocation' || !isDeskPreparation(item.functionName) || item.status !== 'completed') return;
  const display = item.displayResult;
  if (!display || typeof display !== 'object' || !('value' in display)) return;
  const result = display.value;
  if (!result || typeof result !== 'object' || !('status' in result)) return;
  if (result.status !== 'pending' && !(item.functionName === 'prepare_desk_action' && result.status === 'completed')) return;
  if (item.functionName === 'prepare_desk_item')
    return 'reviewId' in result && isDeskId(result.reviewId) ? result.reviewId : undefined;
  if ('deskReviewId' in result && isDeskId(result.deskReviewId)
    && 'deskRevision' in result && typeof result.deskRevision === 'number'
    && Number.isSafeInteger(result.deskRevision) && result.deskRevision > 0) return result.deskReviewId;
}

export const interactiveFunction = 'present_ui';
export const interactiveTool = 'interactiveAnswers';

export function isPresentationName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed === interactiveFunction || trimmed === interactiveTool;
}

export function isPersonalChatTool(name: string) {
  return isPresentationName(name) || isCodeChatTool(name.trim());
}

/** These preferences belong to personal chat, outside bulk tool selections. */
export function regularTools(tools: readonly ToolInfo[]): ToolInfo[] {
  return tools.filter(tool => !isPersonalChatTool(tool.id))
    .map(tool => ({ ...tool, functions: tool.functions.filter(fn => !isPersonalChatTool(fn.name)) }))
    .filter(tool => tool.functions.length > 0);
}

export function offersInteractiveAnswers(tools: readonly ToolInfo[]) {
  return tools.some(tool => tool.provider === 'gaia-framework' && tool.id === interactiveTool
    && tool.functions.some(func => func.name === interactiveFunction));
}

export function isInteractiveAnswer(item: ChatContentItem) {
  return item.type === 'tool_invocation' && item.toolId === interactiveTool
    && item.functionName === interactiveFunction;
}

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

// Hiding diagnostics must not hide generated content or a required decision.
// Retain media invocation identity before completion so delayed outputs reconcile.
export function retainToolContent(item: ChatContentItem, showDetails = true): boolean {
  return (
    showDetails ||
    item.type !== 'tool_invocation' ||
    isWorkspaceStart(item) ||
    isDeskPreparation(item.functionName) ||
    item.functionName === 'prepare_code_task' ||
    isInteractiveAnswer(item) ||
    item.functionName === 'generate_image' ||
    item.functionName === 'edit_image' ||
    item.functionName === 'layerize_image' ||
    item.functionName === 'generate_video' ||
    item.functionName === 'generate_music' ||
    Boolean(item.pendingApproval)
  );
}

// Retention keeps live identity; visibility requires a result or an approval.
export function hasRenderableToolContent(item: ChatContentItem, showDetails = true): boolean {
  if (showDetails || item.type !== 'tool_invocation' || item.pendingApproval) return true;
  if (item.status !== 'completed') return false;
  if (isInteractiveAnswer(item) || deskReviewId(item)) return true;
  const media = collectToolResultMedia(item.displayResult);
  if (item.functionName === 'generate_music')
    return media.some((output) => output.type === 'audio');
  if (item.functionName === 'generate_video')
    return media.some((output) => output.type === 'video');
  return (
    (item.functionName === 'generate_image' || item.functionName === 'edit_image' || item.functionName === 'layerize_image') &&
    media.some((output) => output.type === 'image')
  );
}
