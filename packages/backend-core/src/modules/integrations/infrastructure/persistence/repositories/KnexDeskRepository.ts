import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import type { ConfigService } from '@gaia-framework/config';
import { SharedTypes } from '../../../../../shared/di/types.js';
import { decrypt, encrypt } from '../../../../../shared/utils/crypto.js';
import { AppError } from '../../../../../shared/types/errorTypes.js';
import { retainedDeskExpiry, type DeskItem } from '../../../domain/models/Desk.js';
import type { DeskOperationOutcome, DeskRecoveryState, DeskRepository } from '../../../domain/ports/repositories/DeskRepository.js';
import { parseDraftReceipt } from '../../../application/services/desk/DeskDraftReceipt.js';

const table = 'integration_desk';

function draftReceipt(result?: string | null) {
  if (!result) return;
  try {
    return parseDraftReceipt(JSON.parse(result)?.message)?.receipt;
  } catch {
    // A legacy or incomplete receipt cannot prove which mailbox draft to check.
    return undefined;
  }
}

@injectable()
export class KnexDeskRepository implements DeskRepository {
  constructor(
    @inject(SharedTypes.KnexClient) private readonly db: Knex,
    @inject(SharedTypes.ConfigService) private readonly config: ConfigService,
  ) {}

  private key() {
    const key = Buffer.from(this.config.getString('integrations.oauthTokenEncryptionKey'), 'hex');
    if (key.length !== 32) throw new AppError(503, 'Configure integration encryption to use the desk.');

    return key;
  }

  private decode(userId: string, row: { id: string; payload: string }): DeskItem {
    const data = JSON.parse(decrypt(JSON.parse(row.payload), this.key()));
    if (data.userId !== userId || data.item.id !== row.id) throw new AppError(409, 'Invalid record.');

    return data.item;
  }

  async get(userId: string, id: string) {
    const row = await this.db(table).where({ userId, id }).first();

    return row ? this.decode(userId, row) : undefined;
  }

  async contactsById(userId: string, ids: string[]) {
    const rows = await this.db(table).where({ userId, kind: 'contact', status: 'completed' })
      .whereIn('id', ids).where('expiresAt', '>', new Date().toISOString()).select('id', 'payload');

    return new Map<string, DeskItem>(rows.map(row => [row.id, this.decode(userId, row)]));
  }

  async list(userId: string) {
    await this.db(table).where({ userId }).where('expiresAt', '<', new Date().toISOString())
      .whereNotIn('status', ['dispatching', 'unknown']).del();

    // Page by immutable ID. The complete contact set is needed to detect duplicate
    // nicknames, and recent receipts must never displace saved or unfinished work.
    const recent = this.db(table).select('id').where({ userId })
      .orderBy('updatedAt', 'desc').orderBy('id').limit(100);
    const query = this.db(table).where({ userId }).where(filter =>
      filter.whereIn('status', ['pending', 'dispatching', 'unknown'])
        .orWhere({ status: 'completed', expiresAt: retainedDeskExpiry })
        .orWhereIn('id', recent));

    const entries: { updatedAt: string; item: DeskItem }[] = [];
    const pageSize = 200;
    let cursor: string | undefined;
    for (;;) {
      const page = query.clone().select('id', 'updatedAt', 'payload').orderBy('id').limit(pageSize);
      if (cursor) page.where('id', '>', cursor);
      const rows = await page;
      for (const row of rows) entries.push({ updatedAt: row.updatedAt, item: this.decode(userId, row) });
      if (rows.length < pageSize) break;
      cursor = rows[rows.length - 1].id;
    }

    entries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return entries.map(entry => entry.item);
  }

  async interrupted(userId: string, item: DeskItem, keys: string[]): Promise<DeskRecoveryState> {
    const cutoff = new Date(Date.now() - 30 * 60000).toISOString();

    // A worker or another reader may have already committed a receipt since the initial read.
    const stored = await this.db(table)
      .where({ userId, id: item.id, revision: item.revision })
      .where(query => query.whereNot('status', 'dispatching').orWhere('updatedAt', '<', cutoff))
      .first('id', 'status', 'payload');

    if (!stored) return { current: item };
    if (stored.status !== 'dispatching') return { current: this.decode(userId, stored) };

    const draft = item.input.kind === 'draft';
    const rows = await this.db('integration_external_operations').where({
      userId, digest: item.digest, provider: item.input.provider, providerAccountId: item.input.providerAccountId!,
      operation: 'desk.' + item.input.kind,
    }).whereIn('operationKey', keys).select('operationKey', 'status', ...(draft ? ['result'] : []));

    const outcomes = new Map<string, DeskOperationOutcome>(rows.map(row => [row.operationKey, {
      status: row.status,
      draftReceipt: draft && row.status === 'succeeded' ? draftReceipt(row.result) : undefined,
    }]));

    return { outcomes };
  }

  async replaceContact(userId: string, original: DeskItem, replacement: DeskItem, pending: DeskItem, receipt: DeskItem) {
    await this.db.transaction(async transaction => {
      await this.save(userId, replacement, original, transaction);
      await this.save(userId, receipt, pending, transaction);
    });
  }

  async propose(userId: string, item: DeskItem, proposalKey: string): Promise<DeskItem> {
    return this.db.transaction(async db => {
      const now = new Date().toISOString();
      await db(table).where({ userId, proposalKey }).where('expiresAt', '<=', now).del();
      await db(table).insert({ userId, id: item.id, ...this.encode(userId, item), proposalKey })
        .onConflict(['userId', 'proposalKey']).ignore();
      const row = await db(table).where({ userId, proposalKey, status: 'pending' }).first();
      if (!row) throw new AppError(409, 'Review has already been handled.');

      return this.decode(userId, row);
    });
  }

  private encode(userId: string, item: DeskItem) {
    return {
      proposalKey: null,
      revision: item.revision,
      kind: item.input.kind,
      status: item.status,
      updatedAt: new Date().toISOString(),
      expiresAt: item.expiresAt,
      payload: JSON.stringify(encrypt(JSON.stringify({ userId, item }), this.key())),
    };
  }

  async save(userId: string, item: DeskItem, expected?: DeskItem, db: Knex = this.db) {
    const data = this.encode(userId, item);
    if (!expected) {
      await db(table).insert({ userId, id: item.id, ...data });

      return;
    }

    const update = db(table).where({
      userId, id: item.id, revision: expected.revision, status: expected.status,
    });
    // A provider lookup can outlast the pending review. Once claimed, keep
    // accepting final receipts and recovery even after the decision deadline.
    if (expected.status === 'pending') update.where('expiresAt', '>', data.updatedAt);
    const affected = await update.update(data);
    if (affected !== 1) throw new AppError(409, 'This review has changed. Refresh to continue.');
  }
}
