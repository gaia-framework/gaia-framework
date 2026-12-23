import type { Knex } from 'knex';
import { readDatabaseTimestamp, type DatabaseTimestamp } from './DatabaseTimestamp.js';

interface ReplyReceipt {
  readonly resultMessageId: string;
  readonly conversationId: string;
  readonly completedAt: DatabaseTimestamp | null;
}

interface MessageTimeRow {
  readonly id: string;
  readonly conversationId: string;
  readonly role: string;
  readonly timestamp: DatabaseTimestamp | null;
}

export function recordedMessageTime(value: DatabaseTimestamp | null): Date | undefined {
  if (value == null) return undefined;
  const date = readDatabaseTimestamp(value);
  return Number.isFinite(date.getTime()) ? date : undefined;
}

/** Legacy SQLite inserts could bind a missing assistant timestamp to NULL.
 * Resolve only the requested page, using a unique completed result in its original chat.
 * Never date an owner statement from another turn, the chat or the current clock.
 */
export async function readMessageTimes(db: Knex, userId: string, rows: readonly MessageTimeRow[]) {
  const times = new Map<string, Date>();
  const undated = new Map<string, string>();
  for (const row of rows) {
    const date = recordedMessageTime(row.timestamp);
    if (date) times.set(row.id, date);
    else if (row.role === 'assistant') undated.set(row.id, row.conversationId);
  }
  if (!undated.size) return times;

  const receipts = await db('runs')
    .select('resultMessageId', 'conversationId')
    .where({ userId, status: 'completed' })
    .whereIn('resultMessageId', [...undated.keys()])
    .groupBy('resultMessageId', 'conversationId')
    .havingRaw('count(*) = 1')
    .max<{ completedAt: string }, ReplyReceipt[]>({ completedAt: 'completedAt' });
  for (const receipt of receipts) {
    if (undated.get(receipt.resultMessageId) !== receipt.conversationId) continue;
    const date = recordedMessageTime(receipt.completedAt);
    if (date) times.set(receipt.resultMessageId, date);
  }
  return times;
}
