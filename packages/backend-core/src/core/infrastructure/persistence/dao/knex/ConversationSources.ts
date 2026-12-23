import type { Knex } from 'knex';
import type { Message } from '../../../../domain/models/messages/Message.js';
import type { RecallObservation, RecallOrigin } from '../../../../domain/ports/repositories/conversations/ConversationRecallCanonicalRepository.js';
import {
  answerEvidenceScore, sharesEvidencePhrase, containsSensitiveConversationRecallText, extractConversationRecallText, hashConversationRecallText,
  sanitizeConversationRecallTitle,
} from '../../../../domain/services/conversation-recall/ConversationRecallPolicy.js';
import { readMessageTimes } from './MessageTimes.js';
import { applyContextScope } from './ContextScopeQuery.js';

type Sources = NonNullable<Message['conversationSources']>;
const table = 'conversation_answer_sources';

function canonical(content: unknown) {
  const items = typeof content === 'string' ? JSON.parse(content) : content;
  return Array.isArray(items) ? extractConversationRecallText(items) : '';
}

async function scopeHash(db: Knex, userId: string, origin: string, target: string) {
  const rows = await db('conversations as c')
    .join('conversation_participants as cp', 'cp.conversationId', 'c.id')
    .leftJoin('projects as p', 'p.id', 'c.projectId')
    .whereNull('c.sourceServiceUserId')
    .where({ 'cp.userId': userId, 'cp.participantType': 'user' })
    .whereIn('c.id', [origin, target]).where({ 'c.userId': userId, 'c.fresh': false, 'c.purpose': 'chat' })
    .select('c.id', 'c.assistantId', 'c.projectId', 'p.memoryMode').orderBy('c.id');
  if (rows.length !== 2 || rows[0].assistantId !== rows[1].assistantId) return undefined;
  return hashConversationRecallText(JSON.stringify(rows));
}

function lastMessage(db: Knex, conversationId: string) {
  return db('messages').where({ conversationId }).whereNotNull('sequence')
    .orderBy('sequence', 'desc').first('id');
}

export async function recordConversationSources(db: Knex, origin: RecallOrigin, observations: RecallObservation[]) {
  const { runId, conversationId, userId } = origin;
  if (!observations.length) return;
  // Keep room for both the direct sample and its verified originals.
  // The final response still exposes at most three distinct conversations.
  const candidates = observations.filter(item => item.conversationId !== conversationId).slice(0, 6)
    .flatMap(item => {
      const alternatives = item.following ? [item.following] : item.earlier?.slice(0, 5) ?? [];
      return [item, ...alternatives.map(row => ({ ...row, conversationId: item.conversationId }))];
    });
  if (!candidates.length) return;
  await db.transaction(async trx => {
    const run = await trx('runs').where({ id: runId, userId, conversationId, origin: 'interactive' })
      .whereNull('subagentId').first('id');
    if (!run) return;
    const rows = await trx('messages').whereIn('id', candidates.map(item => item.messageId))
      .select('id', 'conversationId', 'content');
    const observedAt = new Date();
    const bindings = new Map<string, { scopeHash: string; lastMessageId: string }>();
    for (const row of rows) {
      const text = canonical(row.content);
      const match = candidates.find(item => item.messageId === row.id && item.conversationId === row.conversationId);
      if (!match?.text || !text.includes(match.text) || containsSensitiveConversationRecallText(text)) continue;
      let binding = bindings.get(row.conversationId);
      if (!binding) {
        const scope = await scopeHash(trx, userId, conversationId, row.conversationId);
        const last = await lastMessage(trx, row.conversationId);
        if (!scope || !last) continue;
        binding = { scopeHash: scope, lastMessageId: last.id };
        bindings.set(row.conversationId, binding);
      }
      await trx(table).insert({
        runId, messageId: row.id, contentHash: hashConversationRecallText(text), ...binding, observedAt,
      })
        .onConflict(['runId', 'messageId']).ignore();
    }
  });
}

interface SourceQuery {
  userId: string;
  conversationId: string;
  runId?: string;
  answers?: string[];
  defaultEnabled: boolean;
}

interface ObservedRow {
  sequence: number;
  role: string;
  title: string;
  runId: string;
  resultMessageId: string;
  conversationId: string;
  observedAt: string | Date;
  content: unknown;
  contentHash: string;
}

const literalAnswer = /^\s*[\p{L}\p{M}\p{N}]+[.!。！]?\s*$/u;

// A second lookup can match the assistant's wording more closely than the
// owner's original. Prefer the adjacent statement only when both were
// verified and contain the same exact single-word or numeric answer.
function literalStatementIndex<T extends ObservedRow>(batches: T[][], answers: Map<string, string>) {
  const key = (row: T, sequence: number) => JSON.stringify([row.runId, row.conversationId, sequence]);
  const originals = new Map<string, T>();
  for (const row of batches.flat()) {
    if (row.role !== 'user' || row.sequence == null) continue;
    const answer = answers.get(row.resultMessageId);
    if (!answer || !literalAnswer.test(answer)) continue;
    const text = canonical(row.content);
    if (!/[?？]/u.test(text) && answerEvidenceScore(answer, text) === 1) {
      originals.set(key(row, Number(row.sequence) + 1), row);
    }
  }
  return (row: T) => row.role === 'assistant' ? originals.get(key(row, Number(row.sequence))) : undefined;
}

// The answer did not exist when search ran. Use it only to distinguish
// observed statements from one lookup. Never fetch unseen context.
async function chooseAnchors<T extends ObservedRow>(db: Knex, conversationId: string, rows: T[]) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.runId, row.conversationId, row.observedAt]);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }

  const batches = [...groups.values()];
  const seen = new Set<string>();
  const answerIds = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.resultMessageId)) answerIds.add(row.resultMessageId);
    seen.add(row.resultMessageId);
  }
  const answers = new Map<string, string>();
  if (answerIds.size) {
    const replies = await db('messages').where({ conversationId, role: 'assistant' })
      .whereIn('id', [...answerIds]).select('id', 'content');
    for (const reply of replies) answers.set(reply.id, canonical(reply.content));
  }

  const verified = batches.filter(group =>
    group.every(row => hashConversationRecallText(canonical(row.content)) === row.contentHash));
  const anchors = verified.flatMap(group => {
    const answer = answers.get(group[0].resultMessageId);
    if (!answer || group.length === 1) return [group[0]];
    // A group contains a search hit and correction, or a recent-turn sample.
    // Resolve literal ties in favor of the later statement,
    // including responses that translate rather than quote the source.
    // A translated answer can give the title verbatim while translating
    // the actual choice. Do not award the first statement title credit.
    const title = sanitizeConversationRecallTitle(group[0].title);
    const body = answer.toLowerCase().replaceAll(title.toLowerCase(), " ");
    const quoted = group.filter(row => sharesEvidencePhrase(body, canonical(row.content)));
    const candidates = quoted.length ? quoted : group;
    const score = (row: T) => answerEvidenceScore(body, canonical(row.content));
    const [first, ...remaining] = candidates;
    return [remaining.reduce((best, row) => score(row) >= score(best) ? row : best, first)];
  });
  const preceding = literalStatementIndex(verified, answers);
  return [...new Set(filterIncidentalSources(anchors, answers).map(row => preceding(row) ?? row))];
}

// When two chats have the same name, the title alone cannot justify a
// second link. Keep both for a clarification or when the answer translates
// the earlier discussion and neither has direct textual support.
function supportedTopic(row: ObservedRow, answer: string | undefined, text: string) {
  if (!answer || row.role !== 'user' || /[?？؟]/u.test(answer) || /[?？؟]/u.test(text)) return false;
  const title = sanitizeConversationRecallTitle(row.title);
  return answerEvidenceScore(answer.toLowerCase().replaceAll(title.toLowerCase(), " "), text) >= 1;
}

// Drop incidental sources when two conversations strongly support the
// reply, or a single-word or numeric answer has exact support in one.
// Keep ties and translated answers that have no literal support.
function filterIncidentalSources<T extends ObservedRow>(anchors: T[], answers: Map<string, string>) {
  const strong = new Map<string, Set<string>>();
  const literalAnswers = new Set<string>();
  const supportedTopics = new Set<string>();
  const scored = anchors.map(row => {
    const answer = answers.get(row.resultMessageId);
    const text = canonical(row.content);
    const score = answer ? answerEvidenceScore(answer, text) : 0;
    if (score === 1 && answer && literalAnswer.test(answer)) literalAnswers.add(row.runId);
    if (score >= 2) {
      const ids = strong.get(row.runId) ?? new Set<string>();
      ids.add(row.conversationId);
      strong.set(row.runId, ids);
    }
    const topic = JSON.stringify([row.runId, row.title]);
    if (score && row.title && supportedTopic(row, answer, text)) supportedTopics.add(topic);
    return { row, score, topic, question: /[?？؟]/u.test(text) };
  });
  return scored.filter(({ row, score, topic }) => score || (
    !supportedTopics.has(topic) && !literalAnswers.has(row.runId) && (strong.get(row.runId)?.size ?? 0) < 2
  ))
    .sort((a, b) => Number(a.question) - Number(b.question) || b.score - a.score)
    .map(item => item.row);
}

// Never persist a title or excerpt. Resolve the owner, membership, current
// sharing boundary, preference and canonical text again at each presentation.
async function currentSourceRows(db: Knex, input: SourceQuery) {
  const { userId, conversationId, runId, answers } = input;
  if (!runId && !answers?.length) return [];
  const origin = await db('conversations as c')
    .join('conversation_participants as cp', 'cp.conversationId', 'c.id')
    .leftJoin('projects as p', 'p.id', 'c.projectId')
    .whereNull('c.sourceServiceUserId')
    .where({ 'c.id': conversationId, 'c.userId': userId, 'c.fresh': false, 'c.purpose': 'chat',
      'cp.userId': userId, 'cp.participantType': 'user' })
    .first('c.assistantId', 'c.projectId', 'p.userId as projectOwner', 'p.memoryMode');
  if (!origin || (origin.projectId && origin.projectOwner !== userId)) return [];
  const sources = db(table + ' as s')
    .join('runs as r', 'r.id', 's.runId')
    .join('messages as m', 'm.id', 's.messageId')
    .join('conversations as c', 'c.id', 'm.conversationId')
    .join('conversation_participants as cp', 'cp.conversationId', 'c.id')
    .leftJoin('conversation_recall_preferences as pref', 'pref.userId', 'cp.userId')
    .whereNull('c.sourceServiceUserId')
    .whereNull('r.subagentId')
    .where({ 'r.status': 'completed', 'r.origin': 'interactive' })
    .where({ 'r.userId': userId, 'r.conversationId': conversationId, 'c.userId': userId,
      'c.purpose': 'chat', 'c.fresh': false, 'cp.userId': userId, 'cp.participantType': 'user',
      'c.assistantId': origin.assistantId ?? null })
    .whereNot('c.id', conversationId)
    .whereRaw('COALESCE(pref."enabled", ?) = ?', [input.defaultEnabled, true])
    .select('r.id as runId', 'r.resultMessageId', 'm.conversationId', 'c.title', 'm.role', 'm.timestamp',
      's.messageId', 's.contentHash', 's.observedAt', 'm.content', 'm.sequence', 's.lastMessageId', 's.scopeHash')
    .orderBy('s.observedAt', 'desc').orderBy('m.sequence', 'asc');
  applyContextScope(sources, 'c.projectId', userId, {
    version: 1, mode: origin.memoryMode ?? 'default', projectId: origin.projectId,
  });
  const answer = db('messages as answer').where('answer.conversationId', conversationId)
    .where('answer.role', 'assistant')
    .whereRaw('cast(?? as text) = ??', ['answer.id', 'r.resultMessageId']);
  if (runId) sources.where('s.runId', runId);
  else {
    sources.whereIn('r.resultMessageId', answers!);
    answer.whereIn('answer.id', answers!);
  }
  sources.whereExists(answer);
  return chooseAnchors(db, conversationId, await sources);
}

export async function readConversationSources(db: Knex, input: SourceQuery) {
  const result = new Map<string, Sources>();
  const { userId, runId } = input;
  const rows = await currentSourceRows(db, input);
  const times = await readMessageTimes(db, userId, rows.map(row => ({ ...row, id: row.messageId })));
  for (const row of rows) {
    const key = runId ?? row.resultMessageId;
    const list = result.get(key) ?? [];
    if (list.length >= 3 || list.some(item => item.conversationId === row.conversationId)) continue;
    const timestamp = times.get(row.messageId);
    list.push({
      conversationId: row.conversationId, messageId: row.messageId,
      title: sanitizeConversationRecallTitle(row.title),
      ...(timestamp && { timestamp: timestamp.toISOString() }),
    });
    result.set(key, list);
  }
  return result;
}

// One hop only. The intermediate answer and every original must still be
// eligible. Never turn a recap of a superseded decision into current evidence.
export async function readOriginalStatements(db: Knex, input: SourceQuery) {
  const rows = await currentSourceRows(db, input);
  const result = [];
  for (const row of rows.slice(0, 6)) {
    if (row.role !== 'user' || row.sequence == null || !row.timestamp) continue;
    const last = await lastMessage(db, row.conversationId);
    if (last?.id !== row.lastMessageId) continue;
    const scope = await scopeHash(db, input.userId, input.conversationId, row.conversationId);
    if (!scope || row.scopeHash !== scope) continue;
    result.push({
      conversationId: String(row.conversationId),
      title: sanitizeConversationRecallTitle(row.title),
      messageId: String(row.messageId),
      sequence: Number(row.sequence),
      createdAt: new Date(row.timestamp),
      text: canonical(row.content),
    });
  }
  return result;
}

// The prior answer is the handle. No bearer reference or transcript is copied
// between devices. A new answer, scope change, later correction or expiry
// makes an old choice unusable. The caller must still authorize history.
export async function checkConversationChoice(
  db: Knex, origin: RecallOrigin, target: string, defaultEnabled: boolean, now = new Date(),
): Promise<boolean> {
  const { userId, conversationId, runId } = origin;
  const current = await db('runs').where({ id: runId, userId, conversationId, origin: 'interactive' })
    .whereNull('subagentId').first('triggerMessageId');
  if (!current) return false;
  const trigger = await db('messages').where({ conversationId, id: current.triggerMessageId, role: 'user' }).first('sequence');
  if (!trigger?.sequence) return false;
  const prior = await db('messages').where({ conversationId })
    .where('sequence', '<', trigger.sequence).orderBy('sequence', 'desc').first('id', 'role');
  if (prior?.role !== 'assistant') return false;
  const eligible = await readConversationSources(db, { userId, conversationId, answers: [prior.id], defaultEnabled });
  const match = eligible.get(prior.id)?.find(source => source.conversationId === target);
  if (!match) return false;
  const binding = await db(table + ' as s').join('runs as r', 'r.id', 's.runId')
    .where({ 'r.userId': userId, 'r.conversationId': conversationId, 'r.resultMessageId': prior.id, 's.messageId': match.messageId })
    .first('s.scopeHash', 's.lastMessageId', 's.observedAt');
  if (!binding) return false;
  const age = now.valueOf() - new Date(binding.observedAt).valueOf();
  return age >= 0 && age < 15 * 60_000 && binding.lastMessageId === (await lastMessage(db, target))?.id
    && binding.scopeHash === await scopeHash(db, userId, conversationId, target);
}
