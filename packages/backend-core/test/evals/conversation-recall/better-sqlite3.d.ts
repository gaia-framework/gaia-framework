declare module "better-sqlite3" {
  interface Statement {
    run(...parameters: unknown[]): unknown;
    get(...parameters: unknown[]): unknown;
    all(parameters?: Record<string, string | number>): unknown[];
  }

  export default class Database {
    constructor(filename: string);
    exec(sql: string): this;
    prepare(sql: string): Statement;
    loadExtension(path: string, entryPoint?: string): this;
    transaction<T extends (...args: never[]) => unknown>(fn: T): T;
    close(): void;
  }
}
