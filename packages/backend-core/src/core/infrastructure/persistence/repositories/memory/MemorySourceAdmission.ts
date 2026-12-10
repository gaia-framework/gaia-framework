import type { VoiceIdentity, VoiceTranscriptEntry, VoiceTranscriptUpdate } from '../../../../domain/models/voice/VoiceSession.js';
import type { RealtimeSpeechPermit, FinalCallerTranscript } from '../../../../domain/ports/repositories/knowledge/CognitiveMemoryStore.js';
import type { Knex } from 'knex';
import { readDatabaseTimestamp } from '../../dao/knex/DatabaseTimestamp.js';
import { extractConversationRecallText, hashConversationRecallText, containsSensitiveConversationRecallText } from '../../../../domain/services/conversation-recall/ConversationRecallPolicy.js';

export function sourceText(content: unknown, includeSpoken = false): string | null {
  const all = typeof content === 'string' ? JSON.parse(content) : content;
  const parts = includeSpoken && Array.isArray(all) ? all.filter(p => p?.type !== 'audio') : all;
  if (!Array.isArray(parts) || !parts.every((p) => p?.type === 'text' && typeof p.text === 'string'))
    return null;
  const text = extractConversationRecallText(parts);
  // A tool command and its serialized arguments or quoted payload are not an owner's new assertion.
  if (
    text &&
    /^(?:please\s+)?(?:call|use|invoke|create|schedule|activate|export|publish)\b/iu.test(text) &&
    /\b(?:create_scheduled_task|create_workflow|create_watcher|commitmentMemoryId|procedureMemoryId)\b/u.test(
      text,
    ) &&
    /[{}]/u.test(text)
  )
    return null;
  return text && text.length <= 8000 && !containsSensitiveConversationRecallText(text) ? text : null;
}

export function authorizedMemoryConversation(q: Knex.QueryBuilder) {
  q.join('conversation_participants as cp', function () {
    this.on('cp.conversationId', '=', 'c.id').andOn('cp.userId', '=', 'c.userId');
  })
    .where('cp.participantType', 'user')
    .where('c.purpose', 'chat').where('c.fresh', false)
    .whereNotExists(
      q.client
        .queryBuilder()
        .from('conversation_participants as other')
        .whereRaw('?? = ??', ['other.conversationId', 'c.id'])
        .where('other.participantType', 'user')
        .whereRaw('?? <> ??', ['other.userId', 'c.userId']),
    )
    .whereNotExists(
      q.client
        .queryBuilder()
        .from('conversation_recall_preferences as rp')
        .whereRaw('?? = ??', ['rp.userId', 'c.userId'])
        .where('rp.enabled', false),
    );
}

export async function recordAuthorizedMemoryTurn(
  tx: Knex.Transaction,
  userId: string,
  runId: string,
  messageId: string,
  expectedProject: string | null,
) {
  // Serialize source admission with a Fresh edit, including turns already in flight.
  const parent = await tx('conversations').where({ userId }).whereIn('id',
    tx('runs').where({ id: runId, userId }).select('conversationId')).forShare().first();
  if (!parent || parent.fresh) return;
  const prefs = await tx('memory_learning').where({ userId, enabled: true }).forUpdate().first();
  if (!prefs) return;
  const row = await tx('runs as r')
    .join(
      'messages as m',
      'm.id',
      tx.raw('CAST(?? AS ' + (tx.client.config.client === 'pg' ? 'uuid' : 'text') + ')', [
        'r.triggerMessageId',
      ]),
    )
    .join('conversations as c', 'c.id', 'm.conversationId')
    .whereRaw('?? = ??', ['r.conversationId', 'c.id'])
    .where({
      'r.id': runId,
      'r.origin': 'interactive',
      'r.userId': userId,
      'c.userId': userId,
      'm.id': messageId,
      'm.role': 'user',
    })
    .modify(authorizedMemoryConversation)
    .first('m.content', 'm.timestamp', 'c.id as conversationId', 'c.projectId');
  if (!row) return;
  if (expectedProject !== row.projectId) return;
  const text = sourceText(row.content);
  const observedAt = readDatabaseTimestamp(row.timestamp).getTime();
  if (!text || !Number.isFinite(observedAt) || observedAt < Number(prefs.enabledSince)) return;
  return enqueueSource(tx, userId, messageId, row, text, observedAt);
}

async function enqueueSource(tx: Knex.Transaction, userId: string, messageId: string,
  row: { projectId: string | null; conversationId: string }, text: string, observedAt: number) {
  const cutoff = await tx('memory_scope_cutoffs')
    .where({ userId })
    .whereIn('scopeKey', ['*', row.projectId ?? 'personal'])
    .where('cutoff', '>=', observedAt)
    .first();
  if (cutoff || (await tx('memory_assertions').where({ userId, messageId, revoked: true }).first())) return;
  await tx('memory_sources')
    .insert({
      messageId,
      conversationId: row.conversationId,
      userId,
      projectId: row.projectId,
      contentHash: hashConversationRecallText(text),
      observedAt,
      availableAt: observedAt,
    })
    .onConflict('messageId')
    .ignore();
  return true;
}

export async function openRealtimeSpeech(tx: Knex.Transaction, userId: string, conversationId: string): Promise<RealtimeSpeechPermit | undefined> {
  if (!await tx('conversations').where({id:conversationId,userId}).forShare().first('id')) return;
  const owner = await tx('conversations as c').where({'c.userId':userId,'c.id':conversationId})
    .modify(authorizedMemoryConversation).first('c.id');
  if (!owner || !await tx('memory_learning').where({userId,enabled:true}).forUpdate().first('userId')) return;
  await tx('memory_voice_policies').insert({userId,conversationId}).onConflict('conversationId').ignore();
  const policy = await tx('memory_voice_policies').where({userId,conversationId}).first('revision');
  return policy && {userId, conversationId, revision:Number(policy.revision), openedAt:Date.now()};
}

export async function captureRealtimeSpeech(tx: Knex.Transaction, permit: RealtimeSpeechPermit, source: FinalCallerTranscript) {
  const {userId,conversationId,revision} = permit;
  if (!await tx('conversations').where({id:conversationId,userId}).forShare().first('id')) return;
  const pref = await tx('memory_learning').where({userId,enabled:true}).forUpdate().first('enabledSince');
  if (!pref || !await tx('memory_voice_policies').where({userId,conversationId,revision}).forShare().first('conversationId')) return;
  const row = await tx('messages as m').join('conversations as c','c.id','m.conversationId')
    .where({'m.conversationId':conversationId,'m.role':'user','c.userId':userId,'m.realtimeSessionId':source.sessionId,
      'm.realtimeEntryId':source.entryId}).modify(authorizedMemoryConversation)
    .first('m.id','m.content','m.timestamp','m.conversationId','c.projectId');
  if (!row) return;
  const observedAt = readDatabaseTimestamp(row.timestamp).getTime();
  const text = sourceText(row.content,true);
  if (!text || text !== sourceText([{type:'text',text:source.text}]) || !Number.isFinite(observedAt)
    || observedAt < Math.max(Number(pref.enabledSince),permit.openedAt)) return;
  return enqueueSource(tx,userId,row.id,row,text,observedAt);
}

export async function admitSpokenSession(tx: Knex.Transaction, identity: VoiceIdentity) {
  const {sessionId, epoch, userId, conversationId} = identity;
  const owner = await tx('conversations as c').where({'c.id':conversationId, 'c.userId':userId})
    .modify(authorizedMemoryConversation).first('c.id');
  if (!owner || !await tx('memory_learning').where({userId, enabled:true}).forUpdate().first('userId')) return;
  await tx('memory_voice_sessions').insert({sessionId,epoch,userId,conversationId}).onConflict('sessionId').ignore();
}

// Called only inside the transaction accepting new provider fragments from a fenced voice session.
export async function stageSpokenEntries(tx: Knex.Transaction, identity: VoiceIdentity, updates: VoiceTranscriptUpdate[]) {
  const first = updates.filter(({ fragment, entry }) => fragment.speaker === 'user' && entry.speaker === 'user' && entry.revision === 1);
  if (!first.length) return;
  const owner = await tx('conversations as c').where({ 'c.id': identity.conversationId, 'c.userId': identity.userId })
    .modify(authorizedMemoryConversation).first('c.projectId');
  if (!owner) return;
  const pref = await tx('memory_learning').where({ userId: identity.userId, enabled: true }).forUpdate().first('enabledSince');
  if (!pref) return;
  if (!await tx('memory_voice_sessions').where({ sessionId:identity.sessionId, epoch:identity.epoch,
    userId:identity.userId, conversationId:identity.conversationId }).forShare().first('sessionId')) return;
  const rows = first.filter(({ fragment }) => fragment.receivedAt >= Number(pref.enabledSince)).map(({ fragment, entry }) => ({
    entryId: entry.id, sessionId: identity.sessionId, epoch: identity.epoch, userId: identity.userId,
    conversationId: identity.conversationId, projectId: owner.projectId, observedAt: fragment.receivedAt,
  }));
  if (rows.length) await tx('memory_voice_candidates').insert(rows).onConflict('entryId').ignore();
}

export async function finishSpokenEntries(tx: Knex.Transaction, identity: VoiceIdentity) {
  const key = { sessionId: identity.sessionId, epoch: identity.epoch, userId: identity.userId, conversationId: identity.conversationId };
  const grant = tx('memory_voice_sessions').where(key);
  if (!await grant.clone().first('sessionId')) return false;
  if (!await tx('memory_learning').where({ userId: identity.userId, enabled: true }).forUpdate().first('userId')) {
    await grant.delete();
    return false;
  }
  if (!await grant.clone().forUpdate().first('sessionId')) return false;
  const rows = await tx('memory_voice_candidates as v')
    .join('conversations as c', 'c.id', 'v.conversationId').modify(authorizedMemoryConversation)
    .join('memory_learning as p', 'p.userId', 'v.userId')
    .join('voice_entry_projections as e', 'e.id', 'v.entryId')
    .join('messages as m', 'm.realtimeEntryId', 'v.entryId')
    .where({ 'v.sessionId': identity.sessionId, 'v.epoch': identity.epoch, 'v.conversationId': identity.conversationId,
      'v.userId': identity.userId, 'c.userId': identity.userId, 'p.enabled': true, 'm.role': 'user',
      'm.conversationId': identity.conversationId, 'm.realtimeSessionId': identity.sessionId })
    .whereRaw('?? >= ??', ['v.observedAt', 'p.enabledSince'])
    .select('v.*', 'e.entry', 'm.id as messageId', 'c.projectId as currentProject', 'm.content');
  let added = false;
  for (const row of rows) {
    const entry: VoiceTranscriptEntry = typeof row.entry === 'string' ? JSON.parse(row.entry) : row.entry;
    if (entry.speaker !== 'user' || entry.messageId !== row.messageId || entry.epoch !== identity.epoch
      || row.projectId !== row.currentProject) continue;
    const text = sourceText(row.content, true);
    if (!text || text !== sourceText([{type:'text', text:entry.text}])) continue;
    if (await enqueueSource(tx, identity.userId, row.messageId, row, text, Number(row.observedAt))) added = true;
  }
  await grant.delete();
  return added;
}
