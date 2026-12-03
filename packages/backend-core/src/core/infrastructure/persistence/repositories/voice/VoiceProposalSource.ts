import type { Knex } from 'knex';
import { voiceProposalHash, type VoiceFirstToolProposal } from '../../../../domain/models/voice/VoiceFirstToolProposal.js';
import type { VoiceSessionRecord, VoiceTranscriptEntry } from '../../../../domain/models/voice/VoiceSession.js';
import type { Message } from '../../../../domain/models/messages/Message.js';

function decode<T>(value: string | T): T {
  return typeof value === 'string' ? JSON.parse(value) as T : value;
}

/** Hold both transcript projection and canonical message authority until the caller's transaction commits. */
export async function readVoiceProposalSource(trx: Knex.Transaction, sessionId: string, userId: string, proposal: VoiceFirstToolProposal) {
  const row = await trx('voice_sessions').where({ sessionId, userId }).forUpdate().first('state');
  const session = row?.state ? decode<VoiceSessionRecord>(row.state) : undefined;
  const captured = [{ messageId: proposal.messageId, entryId: proposal.caption?.entryId, revision: proposal.caption?.revision, assistantTextHash: undefined },
    ...(proposal.caption?.following ?? [])];
  const messages = session ? await trx('messages').where({ conversationId: session.conversationId })
    .whereIn('id', captured.map(part => part.messageId)).orderBy('id').forUpdate().select('id', 'role', 'content') : [];
  const projections = proposal.caption ? await trx('voice_entry_projections').where({ sessionId })
    .whereIn('id', captured.flatMap(part => part.entryId ? [part.entryId] : [])).orderBy('id').forUpdate().select('id', 'entry') : [];

  const texts = new Map<string, { text: string; role: string }>();
  for (const row of messages) {
    const content = decode<Message['content']>(row.content);
    if (content.length === 1 && content[0].type === 'text') texts.set(row.id, { text: content[0].text, role: row.role });
  }
  const entries = new Map<string, VoiceTranscriptEntry>(projections.map(row => [row.id, decode<VoiceTranscriptEntry>(row.entry)]));
  const snapshots = captured.map(part => {
    const message = texts.get(part.messageId);
    const text = message?.text;
    const role = part.assistantTextHash ? 'assistant' : 'user';
    const entry = part.entryId ? entries.get(part.entryId) : undefined;
    const sameProjection = !part.entryId || entry?.revision === part.revision && entry?.messageId === part.messageId
      && entry.speaker === role && entry.text === text;
    const matches = text !== undefined && message?.role === role && sameProjection
      && (!part.assistantTextHash || voiceProposalHash(text) === part.assistantTextHash);

    return { text, revision: entry?.revision, projected: entry?.text, matches };
  });
  const hash = snapshots.every(snapshot => snapshot.text !== undefined)
    ? voiceProposalHash(snapshots.filter((_, i) => !captured[i].assistantTextHash).map(snapshot => snapshot.text).join('\n').trim()) : undefined;
  const current = !!session && messages.length === captured.length && hash === proposal.sourceHash && snapshots.every(part => part.matches);
  // Preserve existing single-caption review identities across worker restarts.
  const revisionKey = voiceProposalHash(snapshots.length === 1 ? [hash, snapshots[0].revision] : snapshots);

  return { current, session, revisionKey };
}
