import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { References, WorkReceipt } from '../../../activity/application/WorkLookup.js';
import type { Knex } from 'knex';
import type { ContextStorage, SelectionKey } from '../../application/ContextService.js';

type Reference = Parameters<ContextStorage['select']>[1];
const table = 'delegation_selections';

function match(key: SelectionKey) {
  const { userId, device, selectionId } = key;
  const digest = createHash('sha256').update(selectionId).digest('hex');
  return { userId, device, digest };
}

// The one-use receipt is held only by the client. The server stores neither a link nor a usable key.
function encryptionKey(key: SelectionKey) {
  return createHash('sha256').update('selection:v1:').update(key.device).update(key.selectionId).digest();
}

function seal(key: SelectionKey, value: Reference | WorkReceipt) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(key), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

function open<T extends Reference | WorkReceipt>(key: SelectionKey, sealed: string): T {
  const data = Buffer.from(sealed, 'base64');
  const reader = createDecipheriv('aes-256-gcm', encryptionKey(key), data.subarray(0, 12));
  reader.setAuthTag(data.subarray(12, 28));
  return JSON.parse(Buffer.concat([reader.update(data.subarray(28)), reader.final()]).toString('utf8'));
}

export class ContextStore implements ContextStorage, References {
  constructor(private readonly db: Knex) {}

  async purge(now: number) {
    await this.db(table).where('expires', '<=', now).delete();
  }

  async select(key: SelectionKey, value: Reference, sequence: number, now: number, expires: number) {
    await this.purge(now);
    const rows = await this.db(table)
      .insert({ ...match(key), sequence, expires, sealed: seal(key, value) })
      .onConflict(['userId', 'device'])
      .merge()
      .where(`${table}.sequence`, '<', sequence)
      .returning('device');
    return rows.length === 1;
  }

  async consume(key: SelectionKey, now: number) {
    const row = await this.db(table).where(match(key)).where('expires', '>', now).first('sealed');
    // Claim before publishing any content. A concurrent clear, newer selection or second consumer wins at most once.
    if (!row?.sealed || !(await this.clear(key))) return;
    return open<Reference>(key, row.sealed);
  }

  // Separate from handoffs. Only keep a sealed lookup key, revision and expiry.
  async remember(userId: string, device: string, selectionId: string, value: WorkReceipt, now: number) {
    const key = { userId, device, selectionId };
    await this.purge(now);
    const row = { ...match(key), sequence: 0, expires: value.expires, sealed: seal(key, value) };
    await this.db(table).insert(row).onConflict(['userId', 'device']).merge();
  }

  async recall(userId: string, device: string, selectionId: string, now: number) {
    const key = { userId, device, selectionId };
    const row = await this.db(table).where(match(key)).where('expires', '>', now).first('sealed');
    if (row?.sealed) return open<WorkReceipt>(key, row.sealed);
  }

  async clear(key: SelectionKey) {
    // Retain the short-lived sequence watermark to reject replay after revocation.
    const count = await this.db(table).where(match(key)).update({ digest: null, sealed: null });
    return count === 1;
  }
}
