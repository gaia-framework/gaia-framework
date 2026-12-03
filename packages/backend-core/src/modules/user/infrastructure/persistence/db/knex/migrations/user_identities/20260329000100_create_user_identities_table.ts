import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  const isPostgres = knex.client.config.client === "pg";

  await knex.schema.createTable("user_identities", (table) => {
    table.string("id").primary();
    table.string("userId").notNullable().references("id").inTable("users").onDelete("CASCADE");
    table.string("provider").notNullable();
    table.string("providerNamespace").notNullable();
    table.string("providerUserId").notNullable();
    table.string("providerUsername").nullable();
    table.string("providerDisplayName").nullable();
    table.string("email").nullable();
    table.string("passwordHash").nullable();
    table.timestamp("verifiedAt", { useTz: true }).nullable();
    table.timestamp("createdAt", { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt", { useTz: true }).notNullable().defaultTo(knex.fn.now());

    table.unique(["provider", "providerNamespace", "providerUserId"], {
      indexName: "user_identities_provider_namespace_user_unique",
    });
    table.index(["userId"]);
    table.index(["provider"]);
    table.index(
      ["provider", "providerNamespace"],
      "user_identities_provider_namespace_idx",
    );
    if (isPostgres) {
      table.check(`
        (provider = 'msentra' AND (
          "providerNamespace" = 'entra-consumer'
          OR "providerNamespace" ~ '^entra-org:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        ))
        OR (provider <> 'msentra' AND "providerNamespace" = 'global')
      `, [], "user_identities_provider_namespace_check");
    }
  });

  if (isPostgres) {
    await knex.schema.raw(`
      CREATE UNIQUE INDEX user_identities_provider_email_unique
      ON user_identities("provider", "email")
      WHERE "email" IS NOT NULL AND provider <> 'msentra';
    `);
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("user_identities");
}
