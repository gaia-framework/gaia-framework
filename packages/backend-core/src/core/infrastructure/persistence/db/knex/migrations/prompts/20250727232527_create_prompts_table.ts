import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === 'pg';

  await knex.schema.createTable("prompts", (table) => {
    if (isPostgres) {
      table.uuid("id").primary().defaultTo(knex.raw("gen_random_uuid()"));
    } else {
      table.uuid("id").primary(); // No default, generate UUID in app code for SQLite
    }
    
    table.string("name").notNullable();
    table.text("description").nullable();
    table.jsonb("content").notNullable();
    table.string("userId").notNullable().references("id").inTable("users").onDelete("CASCADE");
    table.index(["userId"], "prompts_userId_idx");
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("prompts");
}
