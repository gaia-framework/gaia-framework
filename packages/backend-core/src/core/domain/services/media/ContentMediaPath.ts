import type { ContentMediaContext } from "../../ports/services/media/ContentMediaService.js";

export const WORKING_CONTEXT_SCOPE = "execution/working-context";

export function contentMediaPath(context: ContentMediaContext): string {
  const segments = ["users", safeMediaSegment(context.userId)];

  if (context.conversationId)
    segments.push("conversations", safeMediaSegment(context.conversationId));
  if (context.runId)
    segments.push("runs", safeMediaSegment(context.runId));
  if (context.messageId)
    segments.push("messages", safeMediaSegment(context.messageId));

  segments.push(safeMediaSegment(context.scope));

  return segments.join("/");
}

export function safeMediaSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 160) || "unknown";
}
