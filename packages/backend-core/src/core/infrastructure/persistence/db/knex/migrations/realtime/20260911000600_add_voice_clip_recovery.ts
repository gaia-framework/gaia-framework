import type { Knex } from 'knex';

export async function up(db: Knex): Promise<void> {
  await db.schema.alterTable('voice_message_clips', table => {
    table.integer('attempts').notNullable().defaultTo(0);
    table.bigInteger('retryAt').notNullable().defaultTo(0);
    table.bigInteger('startSample').notNullable().defaultTo(0);
    table.bigInteger('endSample').notNullable().defaultTo(0);
    table.index(['sessionId', 'epoch', 'startSample']);
    table.index(['status', 'retryAt']);
  });

  let after = '';

  for (; ;) {
    const rows = await db('voice_message_clips').where('id', '>', after).orderBy('id').limit(200).select('id', 'clip');

    if (!rows.length)
      break;

    for (const row of rows) {
      const clip = typeof row.clip === 'string' ? JSON.parse(row.clip) : row.clip;

      await db('voice_message_clips').where({ id: row.id }).update({ startSample: clip.startSample, endSample: clip.endSample });
    }

    after = rows[rows.length - 1].id;
  }
}

export async function down(db: Knex): Promise<void> {
  await db.schema.alterTable('voice_message_clips', table => {
    table.dropIndex(['sessionId', 'epoch', 'startSample']);
    table.dropIndex(['status', 'retryAt']);
    table.dropColumns('attempts', 'retryAt', 'startSample', 'endSample');
  });
}
