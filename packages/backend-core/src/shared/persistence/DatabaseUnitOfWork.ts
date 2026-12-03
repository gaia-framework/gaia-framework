const databaseTransactionContextBrand: unique symbol = Symbol('DatabaseTransactionContext');

export interface DatabaseTransactionContext {
  readonly [databaseTransactionContextBrand]: true;
}

export interface DatabaseUnitOfWork {
  execute<T>(work: (transaction: DatabaseTransactionContext) => Promise<T>): Promise<T>;
}

export abstract class BrandedDatabaseTransactionContext implements DatabaseTransactionContext {
  readonly [databaseTransactionContextBrand] = true;
}
