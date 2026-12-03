import { createRequire } from 'node:module';

interface LongevitySqliteDatabase {
  exec(sql: string): unknown;
  pragma(sql: string, options?: { simple: boolean }): unknown;
  prepare(sql: string): { run(...parameters: unknown[]): unknown; all(): unknown[] };
  backup(filename: string): Promise<unknown>;
  close(): void;
}

/** The existing eval declaration omits online backup and read-only constructor options. */
export function openLongevitySqlite(filename: string, options?: { readonly: boolean; fileMustExist: boolean }): LongevitySqliteDatabase {
  const Database = createRequire(import.meta.url)('better-sqlite3') as new (
    filename: string, options?: { readonly: boolean; fileMustExist: boolean }
  ) => LongevitySqliteDatabase;

  return new Database(filename, options);
}
