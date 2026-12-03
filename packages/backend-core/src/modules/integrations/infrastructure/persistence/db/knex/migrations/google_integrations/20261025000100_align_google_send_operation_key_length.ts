import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  if (knex.client.config.client === 'pg') {
    await knex.schema.alterTable('google_send_operations', table => {
      table.string('operationKey', 256).alter({ alterNullable: false });
    });
  }
}

export async function down(knex: Knex): Promise<void> {
  if (knex.client.config.client === 'pg') {
    await knex.transaction(async transaction => {
      await transaction.raw('LOCK TABLE ?? IN ACCESS EXCLUSIVE MODE', ['google_send_operations']);
      const longerKey = await transaction('google_send_operations')
        .whereRaw('length(??) > ?', ['operationKey', 255])
        .first('operationKey');

      if (longerKey) {
        throw new Error('Cannot narrow Gmail operation keys while 256-character keys exist.');
      }

      await transaction.schema.alterTable('google_send_operations', table => {
        table.string('operationKey', 255).alter({ alterNullable: false });
      });
    });
  }
}
