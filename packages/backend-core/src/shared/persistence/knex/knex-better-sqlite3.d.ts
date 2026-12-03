declare module 'knex/lib/dialects/better-sqlite3/index.js' {
  import { Knex } from 'knex';

  export interface SqliteConnection {
    inTransaction: boolean;
    pragma(sql: string): unknown;
  }

  export interface SqliteQuery {
    sql: string;
    [key: string]: unknown;
  }

  export default class BetterSqliteClient extends Knex.Client {
    acquireRawConnection(): Promise<SqliteConnection>;

    _query(connection: SqliteConnection, query: SqliteQuery): Promise<SqliteQuery>;
  }
}
