import type { Knex } from 'knex';
import type { Message } from '../../../../domain/models/messages/Message.js';
import type { MessageWebSource } from '../../../../domain/models/messages/MessageWebSources.js';
import type { WebCapture } from '../../../../domain/models/web/WebCapture.js';

/** Validate immutable source metadata and pin evidence in the canonical message transaction. */
export class KnexWebCaptureReferenceRecorder {
  async addReferences(transaction: Knex.Transaction, message: Message, messageId: string): Promise<void> {
    const sources = message.webSources;

    if (!sources) return;

    if (sources.version !== 1 || !Array.isArray(sources.entries)) throw new Error('Invalid message web sources');

    if (!sources.entries.length) return;

    if (message.role !== 'assistant' || !message.conversationId) throw new Error('Invalid message web source scope');

    const conversation = await transaction('conversations').where({ id: message.conversationId }).first('userId');

    if (!conversation) throw new Error('Web source evidence unavailable');

    const ids = [...new Set(sources.entries.map(source => source.sourceRef))].sort((left, right) => left < right ? -1 : Number(left > right));
    let query = transaction('web_captures').whereIn('id', ids)
      .andWhere({ conversationId: message.conversationId, userId: conversation.userId }).orderBy('id');

    if (!String(transaction.client.config.client).includes('sqlite')) query = query.forShare();

    const rows = await query.select('id', 'capture');
    const captures = new Map<string, WebCapture>(rows.map(row => [row.id, JSON.parse(row.capture) as WebCapture]));

    for (const source of sources.entries) this.requireMatch(source, captures.get(source.sourceRef));

    await transaction('web_capture_references').insert(ids.map(captureId => ({ captureId, messageId })))
      .onConflict(['captureId', 'messageId']).ignore();
  }

  private requireMatch(source: MessageWebSource, capture: WebCapture | undefined): void {
    if (!capture || source.toolInvocationId !== capture.toolInvocationId || source.url !== capture.url
      || source.title !== capture.title || source.faviconUrl !== capture.faviconUrl
      || source.observedKind !== capture.kind || source.observedAt !== capture.observedAt
      || typeof source.citedInAnswer !== 'boolean') {
      throw new Error('Web source evidence unavailable');
    }
  }
}
