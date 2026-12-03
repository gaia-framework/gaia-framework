import BetterSqliteClient, { type SqliteConnection, type SqliteQuery } from 'knex/lib/dialects/better-sqlite3/index.js';
import { setTimeout as delay } from 'node:timers/promises';
import type { Knex } from 'knex';

/** SQLite remains single-writer. Wait asynchronously before a transaction takes its snapshot,
 * so the API and optional media process never block audio while competing for that writer. */
export class ConcurrentSqliteClient extends BetterSqliteClient {
  constructor(config: Knex.Config) {
    super({ ...config, client: 'better-sqlite3' });
  }

  override async acquireRawConnection(): Promise<SqliteConnection> {
    const connection = await super.acquireRawConnection();
    connection.pragma('busy_timeout = 0');

    await this._query(connection, { sql: 'PRAGMA journal_mode = WAL' });

    return connection;
  }

  override async _query(connection: SqliteConnection, query: SqliteQuery): Promise<SqliteQuery> {
    // Knex's SQLite dialect begins deferred transactions, including read-then-write use cases.
    // Acquiring the reservation first prevents SQLITE_BUSY_SNAPSHOT during their later writes.
    const request = /^BEGIN(?:\s+DEFERRED)?;?$/i.test(query.sql.trim()) ? { ...query, sql: 'BEGIN IMMEDIATE;' } : query;
    const mayWait = !connection.inTransaction || /^COMMIT;?$/i.test(request.sql.trim());
    const deadline = performance.now() + 5000;

    for (; ;) {
      try {
        return await super._query(connection, request);
      }
      catch (error) {
        if (!mayWait || !error || typeof error !== 'object' || !('code' in error)
          || error.code !== 'SQLITE_BUSY' || performance.now() >= deadline)
          throw error;

        // Only retry a rejected lock acquisition/implicit statement or still-active COMMIT.
        // Never rerun a transaction callback, tool, upload, or an uncertain external action.
        await delay(5);
      }
    }
  }
}
