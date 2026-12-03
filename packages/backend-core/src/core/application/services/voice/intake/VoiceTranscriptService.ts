import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../infrastructure/di/types.js';
import type { MessageRepository } from '../../../../domain/ports/repositories/conversations/MessageRepository.js';
import type { VoiceSessionRepository } from '../../../../domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { ConversationContextService } from '../../../../domain/services/chat/ConversationContextService.js';
import type { VoiceIdentity, VoiceTranscriptEntry, VoiceTranscriptFragment, VoiceTranscriptUpdate } from '../../../../domain/models/voice/VoiceSession.js';
import { RealtimeWorkingContextRegistry } from '../../realtime/RealtimeWorkingContextRegistry.js';

@injectable()
export class VoiceTranscriptService {
  constructor(
    @inject(CoreTypes.VoiceSessionRepository) private readonly sessions: VoiceSessionRepository,
    @inject(CoreTypes.MessageRepository) private readonly messages: MessageRepository,
    @inject(CoreTypes.ConversationContextService) private readonly context: ConversationContextService,
    @inject(CoreTypes.RealtimeWorkingContextRegistry) private readonly workingContext: RealtimeWorkingContextRegistry
  ) {}

  async persist(
    identity: VoiceIdentity,
    connectionId: string,
    fragment: VoiceTranscriptFragment,
    entry: VoiceTranscriptEntry
  ): Promise<void> {
    return this.persistBatch(identity, connectionId, [{ fragment, entry }]);
  }

  async persistBatch(
    identity: VoiceIdentity,
    connectionId: string,
    updates: VoiceTranscriptUpdate[],
    onMessageCreated?: (messageId: string, sequence: number) => void
  ): Promise<void> {
    if (!updates.length)
      return;

    this.workingContext.beginMessagePersistence(connectionId);

    try {
      await this.sessions.appendFragments(identity, updates);

      const latest = new Map<string, VoiceTranscriptEntry>();

      for (const { entry } of updates)
        if (entry.revision > (latest.get(entry.id)?.revision ?? 0))
          latest.set(entry.id, entry);
      for (const entry of latest.values()) {
        const sequence = await this.materialize(identity, entry);
        if (sequence !== undefined)
          onMessageCreated?.(entry.messageId, sequence);
      }

      await this.context.invalidate(identity.userId, identity.conversationId);

      for (const entry of latest.values())
        this.workingContext.addMessage(connectionId, entry.messageId);

      this.workingContext.completeMessagePersistence(connectionId, updates.at(-1)!.entry.messageId);
    } catch (error) {
      this.workingContext.markUnknown(connectionId);

      throw error;
    }
  }

  async reconcile(identity: VoiceIdentity): Promise<void> {
    for (const entry of await this.sessions.entries(identity.sessionId, identity.userId))
      await this.materialize(identity, entry);

    await this.context.invalidate(identity.userId, identity.conversationId);
  }

  private async materialize(identity: VoiceIdentity, entry: VoiceTranscriptEntry): Promise<number | undefined> {
    const content = [{ type: 'text' as const, text: entry.text }];
    const existing = await this.messages.getMessage(entry.messageId);

    if (existing) {
      const media = existing.content.filter(item => item.type !== 'text');

      await this.messages.updateContent(entry.messageId, [...content, ...media]);
      return undefined;
    }

    const message = await this.messages.save({
      id: entry.messageId,
      conversationId: identity.conversationId,
      role: entry.speaker,
      timestamp: new Date(),
      content,
      voice: { sessionId: identity.sessionId, kind: 'spoken' },
      realtime: { source: { sessionId: identity.sessionId, entryId: entry.id } }
    });

    return message.sequence;
  }
}
