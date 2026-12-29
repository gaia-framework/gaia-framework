import { readMessageTimes } from './MessageTimes.js';
import { readConversationSources } from './ConversationSources.js';
import type { Knex } from 'knex';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import type { Message } from '../../../../domain/models/messages/Message.js';
import type { MessagePage, PageQuery } from '../../../../domain/models/messages/MessagePage.js';

interface Boundary {
  id: string;
  pos: number;
  bytes: number;
}

type Direction = 'before' | 'after';
const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const pageBytes = 2 * 1024 * 1024;

function stale(): never {
  throw new AppError(409, 'History changed. Reload this message.', { code: 'stale_message_cursor' });
}

function unavailable(): never {
  throw new AppError(404, 'Conversation or message unavailable');
}

function cursor(row: Boundary, binding: string, direction: Direction) {
  return Buffer.from(JSON.stringify([binding, direction, row.id, Number(row.pos)])).toString('base64url');
}

function boundary(token: string, binding: string, direction: Direction): Boundary {
  let data: unknown;
  try {
    data = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
  } catch {
    return stale();
  }
  if (!Array.isArray(data) || data[0] !== binding || data[1] !== direction ||
      typeof data[2] !== 'string' || !Number.isSafeInteger(data[3])) return stale();
  return { id: data[2], pos: data[3], bytes: 0 };
}

// Read only IDs and sizes until the delivery budget has been applied. A single
// oversized anchor is still delivered in full, including its interactive state.
function fit(rows: Boundary[], anchor: number, limit: number) {
  let start = anchor;
  let end = anchor;
  let remaining = pageBytes - Number(rows[anchor].bytes);
  while (end - start + 1 < limit && (start > 0 || end < rows.length - 1)) {
    const older = end === rows.length - 1 || (start > 0 && anchor - start <= end - anchor);
    const bytes = Number(rows[older ? start - 1 : end + 1].bytes);
    if (bytes > remaining) break;
    remaining -= bytes;
    if (older) start--;
    else end++;
  }
  return rows.slice(start, end + 1);
}

async function loadBounds(db: Knex, id: string) {
  const legacy = await db('messages').where({ conversationId: id }).whereNull('sequence').first('id');
  const source = () => db('messages').where({ conversationId: id });
  // The normal path uses the unique (conversationId, sequence) index. Only
  // pre-sequence histories require ranking to preserve their original order.
  const positions = () => legacy
    ? db.from(source().select('id', 'content', db.raw(
      'row_number() over (order by ?? asc, ?? asc, ?? asc) as pos', ['sequence', 'timestamp', 'id'],
    )).as('legacy'))
    : source();
  const position = legacy ? 'pos' : 'sequence';
  const size = db.client.config.client === 'pg' ? 'octet_length(content::text)' : 'length(cast(content as blob))';
  const scan = () => (positions() as Knex.QueryBuilder).select('id', { pos: position }, db.raw(size + ' as bytes'));
  return { position, scan };
}

async function selectBounds(
  db: Knex, bounds: Awaited<ReturnType<typeof loadBounds>>, input: PageQuery, binding: string,
) {
  const { scan, position } = bounds;
  const take = input.limit + 1;
  const direction = input.before ? 'before' : 'after';
  const token = input.before ?? input.after;
  if (token) {
    const edge = boundary(token, binding, direction);
    if (db.client.config.client === 'pg' && !guid.test(edge.id)) stale();
    const exists = await scan().where({ id: edge.id, [position]: edge.pos }).first();
    if (!exists) stale();
    const older = direction === 'before';
    const rows: Boundary[] = await scan().where(position, older ? '<' : '>', edge.pos)
      .orderBy(position, older ? 'desc' : 'asc').limit(take);
    if (!rows.length) stale();
    if (older) rows.reverse();
    return { rows, anchor: older ? rows.length - 1 : 0 };
  }
  if (!input.aroundMessageId) {
    const rows: Boundary[] = await scan().orderBy(position, 'desc').limit(take);
    rows.reverse();
    return { rows, anchor: rows.length - 1 };
  }

  const anchor = await scan().where({ id: input.aroundMessageId }).first();
  if (!anchor) unavailable();
  const left: Boundary[] = await scan().where(position, '<', anchor.pos).orderBy(position, 'desc').limit(take);
  const right: Boundary[] = await scan().where(position, '>', anchor.pos).orderBy(position, 'asc').limit(take);
  left.reverse();
  return { rows: [...left, anchor, ...right], anchor: left.length };
}

export async function readMessageWindow(
  db: Knex, conversationId: string, userId: string, input: PageQuery, map: (row: Record<string, unknown>) => Message,
  recall?: { defaultEnabled: boolean },
): Promise<MessagePage> {
  const binding = JSON.stringify([userId, conversationId, input.includeIntermediate === 'true']);
  return await db.transaction(async trx => {
    const chat = await trx('conversations as c').join('conversation_participants as cp', 'cp.conversationId', 'c.id')
      .where({ 'c.id': conversationId, 'c.userId': userId, 'c.purpose': 'chat',
        'cp.userId': userId, 'cp.participantType': 'user' }).first('c.id');
    if (!chat) unavailable();
    if (db.client.config.client === 'pg' && [input.aroundMessageId, input.answerMessageId].some(id => id && !guid.test(id))) {
      unavailable();
    }
    if (input.sourceConversationId) {
      if (!recall || !input.answerMessageId) unavailable();
      const byAnswer = await readConversationSources(trx, {
        userId, conversationId: input.sourceConversationId, answers: [input.answerMessageId], ...recall,
      });
      const allowed = byAnswer.get(input.answerMessageId)?.some(source =>
        source.conversationId === conversationId && source.messageId === input.aroundMessageId);
      if (!allowed) unavailable();
    }
    const latest = await trx('messages').where({ conversationId }).whereNotNull('sequence')
      .orderBy('sequence', 'desc').first('sequence');
    const latestMessageSequence = latest ? Number(latest.sequence) : null;
    const bounds = await loadBounds(trx, conversationId);
    const { rows, anchor } = await selectBounds(trx, bounds, input, binding);
    if (!rows.length) return { messages: [], olderCursor: null, newerCursor: null, atLatest: true, latestMessageSequence };

    const page = fit(rows, anchor, input.limit);
    const first = page[0];
    const last = page[page.length - 1];
    // With only a chat ID and an ID list SQLite can scan the entire chat.
    // Bound the index range as well. Legacy row numbers are not sequences.
    const query = trx('messages').where({ conversationId }).whereIn('id', page.map(row => row.id));
    if (bounds.position === 'sequence') query.whereBetween('sequence', [first.pos, last.pos]);
    const values = await query;
    const answers = values.filter(row => row.role === 'assistant').map(row => row.id);
    const citations = recall && !input.sourceConversationId
      ? await readConversationSources(trx, { userId, conversationId, answers, ...recall })
      : undefined;
    const times = await readMessageTimes(trx, userId, values);
    const byId = new Map(values.map(row => {
      const message = map(row);
      message.timestamp = times.get(row.id);
      const sources = citations?.get(row.id);
      if (sources?.length) message.conversationSources = sources;
      return [row.id, message] as const;
    }));
    const olderCursor = first !== rows[0] || input.after ? cursor(first, binding, 'before') : null;
    const newerCursor = last !== rows.at(-1) || input.before ? cursor(last, binding, 'after') : null;
    return {
      messages: page.map(row => byId.get(row.id) ?? stale()),
      olderCursor, newerCursor, latestMessageSequence, atLatest: !newerCursor,
    };
  }, db.client.config.client === 'pg' ? { isolationLevel: 'repeatable read', readOnly: true } : {});
}
