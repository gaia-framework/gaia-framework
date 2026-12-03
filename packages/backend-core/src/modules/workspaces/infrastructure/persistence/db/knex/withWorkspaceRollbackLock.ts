import { compareOrdinalStrings } from '@gaia-framework/workspace-machine-protocol/ordinal';
import type { Knex } from 'knex';

/** Hold every affected table through both the authority check and the destructive DDL. */
export async function withWorkspaceRollbackLock(
  knex: Knex,
  tables: readonly [string, ...string[]],
  rollback: (transaction: Knex.Transaction) => Promise<void>,
): Promise<void> {
  await knex.transaction(async transaction => {
    if (transaction.client.config.client === 'pg') {
      // A migrator can supply an outer transaction whose snapshot predates this lock.
      const { rows: [settings] } = await transaction.raw('SHOW transaction_isolation');
      if (!['read committed', 'read uncommitted'].includes(settings.transaction_isolation)) {
        throw new Error('Workspace rollback requires a fresh PostgreSQL snapshot after acquiring the table locks');
      }

      const identifiers = tables.map(() => '??').join(', ');
      await transaction.raw(`LOCK TABLE ${identifiers} IN ACCESS EXCLUSIVE MODE`, [...tables].sort(compareOrdinalStrings));
    } else if (transaction.client.dialect === 'sqlite3') {
      // Reserve SQLite's single writer before reading, including inside an outer deferred transaction.
      // The constant-false predicate changes no rows and fires no delete triggers.
      await transaction(tables[0]).whereRaw('0 = 1').delete();
    }

    await rollback(transaction);
  });
}
