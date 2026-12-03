import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { SharedTypes } from '../../di/types.js';
import {
  BrandedDatabaseTransactionContext,
  type DatabaseTransactionContext,
  type DatabaseUnitOfWork,
} from '../DatabaseUnitOfWork.js';

class KnexTransactionContext extends BrandedDatabaseTransactionContext {
  constructor(readonly transaction: Knex.Transaction) {
    super();
  }
}

@injectable()
export class KnexDatabaseUnitOfWork implements DatabaseUnitOfWork {
  constructor(@inject(SharedTypes.KnexClient) private readonly knex: Knex) {}

  execute<T>(work: (transaction: DatabaseTransactionContext) => Promise<T>): Promise<T> {
    return this.knex.transaction(transaction => work(new KnexTransactionContext(transaction)));
  }
}

export function getKnexTransaction(context: DatabaseTransactionContext): Knex.Transaction {
  if (!(context instanceof KnexTransactionContext)) {
    throw new TypeError('Invalid database transaction context');
  }
  return context.transaction;
}
