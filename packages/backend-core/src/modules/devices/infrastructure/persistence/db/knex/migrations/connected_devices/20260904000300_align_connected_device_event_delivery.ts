import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  if (!await knex.schema.hasTable("connected_device_events")) return;

  await addColumn(knex, "sourceEventId", table => table.string("sourceEventId", 128));
  await addColumn(knex, "sourceEventHash", table => table.string("sourceEventHash", 64));
  await addColumn(knex, "streamKey", table => table.string("streamKey", 160));
  await addColumn(knex, "deliveryMode", table => table.string("deliveryMode", 32));
  await addColumn(knex, "expiresAt", table => table.timestamp("expiresAt"));
  await addColumn(knex, "ingressTransport", table => {
    table.string("ingressTransport", 40).notNullable().defaultTo("local_agent_websocket");
  });

  await addIndex(knex, "connected_device_events_source_event_unique", ["deviceId", "sourceEventId"], true);
  await addIndex(knex, "connected_device_events_device_occurred_idx", ["userId", "deviceId", "occurredAt", "id"]);
  await addIndex(knex, "connected_device_events_user_occurred_idx", ["userId", "occurredAt", "id"]);
  await addIndex(knex, "connected_device_events_expires_at_index", ["expiresAt"]);
}

// This forward-only repair restores event-delivery columns expected by the
// current protocol. Rollback must not discard durable device events.
export function down(_knex: Knex): Promise<void> {
  return Promise.resolve();
}

async function addColumn(
  knex: Knex,
  name: string,
  define: (table: Knex.CreateTableBuilder) => void,
): Promise<void> {
  if (await knex.schema.hasColumn("connected_device_events", name)) return;
  await knex.schema.alterTable("connected_device_events", define);
}

async function addIndex(knex: Knex, name: string, columns: string[], unique = false): Promise<void> {
  const present = await Promise.all(columns.map(column => knex.schema.hasColumn("connected_device_events", column)));
  if (present.includes(false) || await hasIndex(knex, name)) return;
  await knex.schema.alterTable("connected_device_events", table => {
    if (unique) table.unique(columns, { indexName: name });
    else table.index(columns, name);
  });
}

async function hasIndex(knex: Knex, name: string): Promise<boolean> {
  if (knex.client.config.client === "pg") {
    const result = await knex.raw(
      "select 1 from pg_indexes where schemaname = current_schema() and indexname = ? limit 1",
      [name],
    );
    return result.rows.length > 0;
  }
  const rows = await knex.raw("pragma index_list('connected_device_events')") as Array<{ name?: string }>;
  return rows.some(row => row.name === name);
}
