import type { Knex } from 'knex';

/** Check optional migration tables afresh and read matching domain rows in one database snapshot. */
export async function readMachineDomainRows(trx: Knex.Transaction, queries: Record<string, Knex.QueryBuilder>): Promise<Set<string>> {
  const tables = Object.keys(queries);
  if (trx.client.config.client !== 'pg') {
    const found = new Set<string>();
    for (const table of tables) {
      if (await trx.schema.hasTable(table) && await queries[table].first()) found.add(table);
    }
    return found;
  }

  const present = await trx.raw<{ rows: Array<{ name: string }> }>(
    `SELECT name FROM unnest(?::text[]) AS domain(name)
     WHERE to_regclass(format('%I.%I', current_schema(), name)) IS NOT NULL`, [tables]);
  if (!present.rows.length) return new Set();
  const checks = present.rows.map(({ name }) =>
    trx.select(trx.raw('?::text AS name', [name])).whereExists(queries[name].select(trx.raw('1'))));
  const rows: Array<{ name: string }> = await trx.unionAll(checks);
  return new Set(rows.map(row => row.name));
}
