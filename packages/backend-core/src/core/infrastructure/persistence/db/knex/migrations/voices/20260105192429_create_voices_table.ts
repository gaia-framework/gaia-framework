import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === 'pg';

  await knex.schema.createTable("voices", (table) => {
    if (isPostgres) {
      table.uuid("id").primary().defaultTo(knex.raw("gen_random_uuid()"));
    } else {
      table.uuid("id").primary(); // For SQLite, generate UUID in app code
    }

    table.string("userId").notNullable();
    table.string("provider").notNullable();
    table.string("externalVoiceId").notNullable();
    table.string("name").notNullable();
    table.text("description").nullable();
    table.jsonb("metadata").nullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("voices");
}