import { randomUUID } from 'node:crypto';
import type { MessageAppService } from '../messages/MessageAppService.js';
import type { ConversationService } from '../../../domain/services/conversations/ConversationService.js';
import type { RealtimeTimelineMetadata } from '../../../domain/models/realtime/RealtimeTimelineMetadata.js';
import { RealtimeTimelineProjector } from './RealtimeTimelineProjector.js';
import { RealtimeWorkingContextRegistry } from './RealtimeWorkingContextRegistry.js';
import type { ContentMediaService } from '../../../domain/ports/services/media/ContentMediaService.js';
import type { ContentItem, ToolInvocationContentItem } from '../../../domain/models/messages/Message.js';
import { pcmToWav } from '../../../../shared/utils/index.js';

export interface RealtimeTranscriptAudioOptions {
  media?: ContentMediaService;
  onUnavailable?: () => void;
}

interface TranscriptEntry {
  metadata: RealtimeTimelineMetadata;
  text: string;
  hypothesis: string;
  announced: boolean;
  sealed: boolean;
  audio: Buffer[];
  audioBytes: number;
  audioUnavailable: boolean;
}

/** Projects providers without item IDs onto GAIA's canonical, persisted chat timeline.
 * Audio transport never waits for storage. Entries are sealed synchronously and saved
 * in order, using the authenticated owner captured when the logical session opens.
 */
export class RealtimeTranscriptSession {
  private readonly projector = new RealtimeTimelineProjector();
  private user?: TranscriptEntry;
  private assistant?: TranscriptEntry;
  private pending = Promise.resolve();
  private readonly toolMessages = new Map<string, { metadata: RealtimeTimelineMetadata; messageId: string; latest: ToolInvocationContentItem }>();
  private queued = 0;
  private closed = false;
  private failed = false;
  private bufferedAudioBytes = 0;

  constructor(
    private readonly context: { connectionId: string; userId: string; conversationId?: string },
    private readonly messages: MessageAppService,
    private readonly conversations: ConversationService,
    private readonly workingContext: RealtimeWorkingContextRegistry,
    private readonly emit: (event: Record<string, unknown>) => void,
    private readonly onFailure: () => void,
    private readonly audioOptions: RealtimeTranscriptAudioOptions = {},
  ) {}

  /** GAIA output contract: mono PCM16 LE, 24 kHz. Bound all queued turns together. */
  appendAssistantAudio(chunk: Buffer): void {
    if (this.closed || this.failed || !this.audioOptions.media || !this.context.conversationId || !chunk.length) return;
    this.user ??= this.create('user');
    const entry = this.assistant ??= this.create('assistant');
    if (entry.sealed || entry.audioUnavailable) return;
    if (this.bufferedAudioBytes + chunk.length > 16 * 1024 * 1024) {
      this.releaseAudio(entry);
      entry.audioUnavailable = true;
      this.audioOptions.onUnavailable?.();
      return;
    }
    entry.audio.push(chunk);
    entry.audioBytes += chunk.length;
    this.bufferedAudioBytes += chunk.length;
  }

  /** Generation completion is independent of the upstream playback/turn boundary. */
  finishGeneration(): Promise<void> {
    if (this.user && !this.user.hypothesis) this.seal(this.user, false);
    if (this.assistant) this.seal(this.assistant, false);
    return this.pending;
  }

  append(role: 'user' | 'assistant', delta: string): RealtimeTimelineMetadata | undefined {
    if (this.closed || this.failed || !delta) return;
    // Reserve the user position even when output transcription arrives first.
    this.user ??= this.create('user');
    if (role === 'user' && this.user.sealed) this.user = this.create('user');
    const entry = role === 'user' ? this.user : (this.assistant ??= this.create('assistant'));
    if (entry.text.length + delta.length > 65536) throw new Error('Realtime transcript turn limit exceeded');
    const previous = entry.text + entry.hypothesis;
    entry.text += delta;
    entry.hypothesis = '';
    this.publishText(entry, previous);
    return entry.metadata;
  }

  replaceInputHypothesis(text: string): void {
    if (this.closed || this.failed) return;
    this.user ??= this.create('user');
    if (this.user.sealed) this.user = this.create('user');
    if (this.user.text.length + text.length > 65536) throw new Error('Realtime transcript turn limit exceeded');
    const previous = this.user.text + this.user.hypothesis;
    this.user.hypothesis = text;
    this.publishText(this.user, previous);
  }

  private publishText(entry: TranscriptEntry, previous: string): void {
    const text = entry.text + entry.hypothesis;
    if (text === previous) return;
    if (!entry.announced) {
      entry.announced = true;
      this.send('conversation.entry.created', entry, { firstTimelineItemId: entry.metadata.itemId });
    }
    if (text.startsWith(previous)) this.send('conversation.entry.delta', entry, { contentType: 'text', delta: text.slice(previous.length) });
    else this.send('conversation.entry.content_item.updated', entry, {
      contentItem: { type: 'text', text, contentItemId: entry.metadata.contentItemId }, status: 'in_progress',
    });
  }

  projectToolInvocation(callId: string, contentItem: ToolInvocationContentItem): void {
    const needsDecision = contentItem.status === 'requires_approval';
    if (this.closed || this.failed) {
      if (needsDecision) throw new Error('The approval cannot be displayed in this call.');
      return;
    }
    if (needsDecision && this.context.conversationId && this.queued >= 128) {
      throw new Error('Realtime transcript persistence queue limit exceeded');
    }

    this.user ??= this.create('user');
    const previous = this.toolMessages.get(callId);
    const record = previous ?? {
      metadata: this.projector.getToolItem({
        ...this.context, providerItemId: callId, entryId: randomUUID(), contentItemId: contentItem.contentItemId,
      }),
      messageId: randomUUID(), latest: contentItem,
    };
    record.latest = contentItem;
    const metadata = record.metadata;
    const event = { ...metadata, timelineItemId: metadata.itemId };
    if (!previous) {
      this.toolMessages.set(callId, record);
      this.emit({ ...event, type: 'conversation.entry.created', firstTimelineItemId: metadata.itemId });
    }
    this.emit({ ...event, type: 'conversation.entry.content_item.updated', status: contentItem.status, contentItem });

    const { conversationId, userId } = this.context;
    if (!conversationId) return;
    if (this.queued >= 128) {
      this.onFailure();
      return;
    }
    this.queued++;
    if (!previous) this.workingContext.beginMessagePersistence(this.context.connectionId);

    this.pending = this.pending.then(async () => {
      if (!await this.conversations.getConversation({ id: conversationId, userId })) throw new Error('Conversation unavailable');

      const message = previous
        ? await this.messages.updateMessageContent(record.messageId, [contentItem], userId, conversationId)
        : await this.messages.saveMessage({
          id: record.messageId, conversationId, role: 'assistant', content: [contentItem],
          realtime: { source: { sessionId: metadata.sessionId, turnId: metadata.turnId,
            entryId: metadata.entryId, timelineItemId: metadata.itemId, contentItemId: metadata.contentItemId } },
        }, userId);
      if (!message?.id) throw new Error('Realtime tool message unavailable');
      record.messageId = message.id;
      if (!this.closed) {
        if (!previous) this.workingContext.completeMessagePersistence(this.context.connectionId, message.id);
        if (record.latest === contentItem) this.emit({ ...event, type: 'conversation.message.persisted', message });
      }
    }).catch(() => {
      if (!this.closed) this.workingContext.markUnknown(this.context.connectionId);
      this.onFailure();
    }).finally(() => { this.queued--; });
  }

  finishInput(): void {
    if (this.user) this.seal(this.user, false);
  }

  finishTurn(interrupted = false): Promise<void> {
    const incomplete = interrupted || Boolean(this.user?.hypothesis || this.assistant?.hypothesis);
    if (this.user) this.seal(this.user, interrupted);
    if (this.assistant) this.seal(this.assistant, interrupted);
    if (incomplete) this.projector.markInterrupted(this.context);
    else this.projector.markCompleted(this.context);
    this.user = undefined;
    this.assistant = undefined;
    return this.pending;
  }

  close(): void {
    if (this.closed) return;
    // Retain received partial text on End Call/disconnect, without claiming completion.
    void this.finishTurn(true);
    this.closed = true;
    this.projector.clearConnection(this.context.connectionId);
  }

  private create(role: 'user' | 'assistant'): TranscriptEntry {
    const context = { ...this.context, providerItemId: randomUUID() };
    const metadata = role === 'user' ? this.projector.getUserItem(context) : this.projector.getAssistantItem(context);
    return { metadata, text: '', hypothesis: '', announced: false, sealed: false, audio: [], audioBytes: 0, audioUnavailable: false };
  }

  private send(type: string, entry: TranscriptEntry, extra: Record<string, unknown> = {}): void {
    if (!this.closed) this.emit({ type, event: type, ...entry.metadata, timelineItemId: entry.metadata.itemId, ...extra });
  }

  private seal(entry: TranscriptEntry, interrupted: boolean): void {
    if (entry.sealed) return;

    if (interrupted || this.failed) this.releaseAudio(entry);

    const text = (entry.text + entry.hypothesis).trim();
    if ((!text && !entry.audioBytes) || this.failed) return;

    entry.sealed = true;
    const content: ContentItem[] = text ? [{
      type: 'text', text, contentItemId: entry.metadata.contentItemId!,
    }] : [];

    if (!entry.announced) {
      entry.announced = true;
      this.send('conversation.entry.created', entry, { firstTimelineItemId: entry.metadata.itemId });
    }
    // A hypothesis left at disconnect is useful text, not a confirmed transcript.
    const status = interrupted || entry.hypothesis ? 'interrupted' : 'completed';

    if (content[0]) this.send('conversation.entry.content_item.updated', entry, { contentItem: content[0], status });

    if (status === 'completed') this.projector.markEntryCompleted(this.context, entry.metadata);

    if (!this.context.conversationId) {
      this.send(
        status === 'interrupted' ? 'conversation.entry.interrupted' : 'conversation.entry.completed',
        entry,
        { entryStatus: status, content }
      );

      return;
    }
    if (++this.queued > 128) throw new Error('Realtime transcript persistence queue limit exceeded');

    this.workingContext.beginMessagePersistence(this.context.connectionId);
    this.pending = this.pending.then(async () => {
      if (this.failed) return;

      const { userId, conversationId, connectionId } = this.context;
      if (!await this.conversations.getConversation({ id: conversationId, userId }))
        throw new Error('Conversation unavailable');

      const metadata = entry.metadata;
      const messageId = randomUUID();

      await this.attachAudio(entry, content, messageId);
      const message = await this.messages.saveMessage({
        id: messageId, conversationId, role: metadata.role as 'user' | 'assistant', content,
        realtime: {
          source: {
            sessionId: metadata.sessionId, turnId: metadata.turnId, entryId: metadata.entryId,
            timelineItemId: metadata.itemId, contentItemId: metadata.contentItemId,
          }
        },
      }, userId);
      if (conversationId && metadata.entryId && metadata.role === 'user' && status === 'completed') {
        await this.workingContext.captureFinalSpeech(connectionId,conversationId,
          { sessionId:metadata.sessionId, entryId:metadata.entryId, text });
      }
      if (!message.id) throw new Error('Persistence returned no message identity');

      if (!this.closed) this.workingContext.completeMessagePersistence(connectionId, message.id);

      this.send(
        'conversation.entry.completed',
        entry,
        { entryStatus: status, content: message.content, message, lastTimelineItemId: metadata.itemId }
      );
      this.send('conversation.message.persisted', entry, { entryStatus: status, message });

      if (status === 'interrupted')
        this.send('conversation.entry.interrupted', entry, { entryStatus: status, reason: 'interrupted' });
    }).catch(() => {
      this.failed = true;

      if (!this.closed) this.workingContext.markUnknown(this.context.connectionId);

      this.onFailure();
    }).finally(() => {
      this.releaseAudio(entry);
      this.queued--;
    });
  }

  private async attachAudio(entry: TranscriptEntry, content: ContentItem[], messageId: string): Promise<void> {
    if (!entry.audioBytes || !this.audioOptions.media) return;
    try {
      if (entry.audioBytes % 2) throw new Error('Incomplete PCM16 frame');
      const data = pcmToWav(Buffer.concat(entry.audio, entry.audioBytes), { numChannels: 1, sampleRate: 24000, bitDepth: 16 });
      content.push(await this.audioOptions.media.storeBinaryMedia({
        type: 'audio', data, mimeType: 'audio/wav', contentItemId: randomUUID(),
      }, {
        userId: this.context.userId, conversationId: this.context.conversationId, messageId,
        scope: `realtime/${entry.metadata.entryId}/audio`, origin: 'realtime_audio', listed: false,
      }));
    } catch {
      // Archival failure must not lose the transcript or stop streamed playback.
      this.audioOptions.onUnavailable?.();
    } finally { this.releaseAudio(entry); }
  }

  private releaseAudio(entry: TranscriptEntry): void {
    this.bufferedAudioBytes -= entry.audioBytes;
    entry.audioBytes = 0;
    entry.audio = [];
  }
}
