import type { FinalCallerTranscript } from '../../../domain/ports/repositories/knowledge/CognitiveMemoryStore.js';
import { injectable } from "inversify";

export type RealtimeWorkingContextSnapshot =
  | Readonly<{
      conversationId?: string;
      state: "unknown";
    }>
  | Readonly<{
      conversationId?: string;
      state: "known";
      messageIds: readonly string[];
    }>;

interface MutableRealtimeWorkingContext {
  conversationId?: string;
  state: "unknown" | "known";
  messageIds: Set<string>;
  pendingPersistenceCount: number;
}

@injectable()
export class RealtimeWorkingContextRegistry {
  private readonly contexts = new Map<string, MutableRealtimeWorkingContext>();

  private readonly speechCaptures = new Map<string, { conversationId: string; capture: (input: FinalCallerTranscript) => Promise<void> }>();

  start(connectionId: string, conversationId?: string | null): void {
    this.contexts.set(this.requireId(connectionId, "connection"), {
      conversationId: this.normalizeId(conversationId),
      state: "unknown",
      messageIds: new Set(),
      pendingPersistenceCount: 0,
    });
  }

  setSpeechCapture(connectionId: string, conversationId: string, capture?: (input: FinalCallerTranscript) => Promise<void>): void {
    if (capture) this.speechCaptures.set(connectionId, {conversationId, capture});
    else this.speechCaptures.delete(connectionId);
  }

  async captureFinalSpeech(connectionId: string, conversationId: string, input: FinalCallerTranscript): Promise<void> {
    const binding = this.speechCaptures.get(connectionId);
    if (binding?.conversationId === conversationId) await binding.capture(input);
  }

  setKnownMessages(connectionId: string, messageIds: readonly string[]): void {
    const context = this.requireContext(connectionId);
    context.messageIds = new Set(this.normalizeIds(messageIds));
    context.state = "known";
  }

  markUnknown(connectionId: string): void {
    const normalizedConnectionId = this.requireId(connectionId, "connection");
    const context = this.contexts.get(normalizedConnectionId);
    if (!context) return;
    context.messageIds.clear();
    context.state = "unknown";
    context.pendingPersistenceCount = 0;
  }

  beginMessagePersistence(connectionId: string): void {
    const normalizedConnectionId = this.requireId(connectionId, "connection");
    let context = this.contexts.get(normalizedConnectionId);
    if (!context) {
      context = {
        state: "unknown",
        messageIds: new Set(),
        pendingPersistenceCount: 0,
      };
      this.contexts.set(normalizedConnectionId, context);
    }
    context.pendingPersistenceCount += 1;
  }

  completeMessagePersistence(connectionId: string, messageId: string): void {
    const context = this.contexts.get(this.requireId(connectionId, "connection"));
    if (!context) return;
    const normalizedMessageId = this.requireId(messageId, "message");
    if (context.state === "known") context.messageIds.add(normalizedMessageId);
    context.pendingPersistenceCount = Math.max(0, context.pendingPersistenceCount - 1);
  }

  addMessage(connectionId: string, messageId: string): void {
    const context = this.contexts.get(this.requireId(connectionId, "connection"));
    if (context?.state === "known") context.messageIds.add(this.requireId(messageId, "message"));
  }

  removeMessage(connectionId: string, messageId: string): void {
    const context = this.contexts.get(this.requireId(connectionId, "connection"));
    if (context?.state === "known") context.messageIds.delete(this.requireId(messageId, "message"));
  }

  snapshot(connectionId: string): RealtimeWorkingContextSnapshot {
    const context = this.contexts.get(this.requireId(connectionId, "connection"));
    if (!context || context.state === "unknown" || context.pendingPersistenceCount > 0) {
      return Object.freeze({
        ...(context?.conversationId ? { conversationId: context.conversationId } : {}),
        state: "unknown" as const,
      });
    }

    return Object.freeze({
      ...(context.conversationId ? { conversationId: context.conversationId } : {}),
      state: "known" as const,
      messageIds: Object.freeze([...context.messageIds]),
    });
  }

  clear(connectionId: string): void {
    this.speechCaptures.delete(connectionId);
    this.contexts.delete(this.requireId(connectionId, "connection"));
  }

  private requireContext(connectionId: string): MutableRealtimeWorkingContext {
    const normalizedConnectionId = this.requireId(connectionId, "connection");
    const context = this.contexts.get(normalizedConnectionId);
    if (!context) throw new Error(`Realtime working context is not initialized for connection ${normalizedConnectionId}`);
    return context;
  }

  private normalizeIds(values: readonly string[]): string[] {
    const result: string[] = [];
    const seen = new Set<string>();
    for (const value of values) {
      const id = this.requireId(value, "message");
      if (!seen.has(id)) {
        seen.add(id);
        result.push(id);
      }
    }
    return result;
  }

  private requireId(value: string, label: string): string {
    const normalized = value.trim();
    if (!normalized) throw new Error(`Realtime working context requires a nonblank ${label} ID`);
    return normalized;
  }

  private normalizeId(value?: string | null): string | undefined {
    const normalized = value?.trim();
    return normalized || undefined;
  }
}
