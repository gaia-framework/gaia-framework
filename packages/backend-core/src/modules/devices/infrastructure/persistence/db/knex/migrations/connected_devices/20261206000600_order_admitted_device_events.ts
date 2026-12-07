import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.alterTable('connected_devices', (table) => {
    table.bigInteger('eventSequence').notNullable().defaultTo(0);
  });
  await db.schema.alterTable('connected_device_events', (table) => {
    table.bigInteger('sourceSequence').nullable();
    table.unique(['deviceId', 'sourceSequence']);
  });
}
export async function down(db: Knex): Promise<void> {
  await db.schema.alterTable('connected_device_events', (table) => {
    table.dropUnique(['deviceId', 'sourceSequence']);
    table.dropColumn('sourceSequence');
  });
  await db.schema.alterTable('connected_devices', (table) => table.dropColumn('eventSequence'));
}
