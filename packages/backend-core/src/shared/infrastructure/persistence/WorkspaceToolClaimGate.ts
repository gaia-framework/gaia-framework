import type { Knex } from 'knex';

/** Shares the durable Run claim transaction. A deferred claim commits only its preparation intent. */
export interface WorkspaceToolClaimGate {
  defer(transaction: Knex.Transaction, runId: string, authorizedToolNames: readonly string[]): Promise<boolean>;
}

export class WorkspaceToolPreparationPending extends Error {}
