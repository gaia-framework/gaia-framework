declare module "better-sqlite3" {
  interface Statement {
    run(...parameters: unknown[]): unknown;
    get(...parameters: unknown[]): unknown;
    all(...parameters: unknown[]): unknown[];
  }

  export default class Database {
    constructor(filename: string, options?: { readonly?: boolean });
    exec(sql: string): this;
    prepare(sql: string): Statement;
    loadExtension(path: string, entryPoint?: string): this;
    transaction<T extends (...args: never[]) => unknown>(fn: T): T;
    close(): void;
  }
}
