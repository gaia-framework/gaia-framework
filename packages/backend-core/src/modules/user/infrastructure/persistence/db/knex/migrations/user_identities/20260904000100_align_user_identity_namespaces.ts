import type { Knex } from "knex";

const TABLE_NAME = "user_identities";
const LEGACY_UNIQUE_NAME = "user_identities_provider_provideruserid_unique";
const NAMESPACED_UNIQUE_NAME = "user_identities_provider_namespace_user_unique";
const NAMESPACE_INDEX_NAME = "user_identities_provider_namespace_idx";

export async function up(knex: Knex): Promise<void> {
  if (!await knex.schema.hasTable(TABLE_NAME)
    || await knex.schema.hasColumn(TABLE_NAME, "providerNamespace")) return;

  await knex.schema.alterTable(TABLE_NAME, table => {
    table.string("providerNamespace").notNullable().defaultTo("global");
  });
  await knex(TABLE_NAME)
    .where({ provider: "msentra" })
    .update({ providerNamespace: "entra-consumer" });

  if (knex.client.config.client === "pg") {
    await alignPostgresConstraints(knex);
  } else {
    await alignSqliteConstraints(knex);
  }
}

export async function down(): Promise<void> {
  // This repair is intentionally forward-only. Removing the namespace would
  // collapse tenant-qualified identities and could lose ownership data.
}

async function alignPostgresConstraints(knex: Knex): Promise<void> {
  await knex.schema.raw(`
    ALTER TABLE ${TABLE_NAME}
      DROP CONSTRAINT IF EXISTS ${LEGACY_UNIQUE_NAME};
    DROP INDEX IF EXISTS user_identities_provider_email_unique;
    ALTER TABLE ${TABLE_NAME}
      ALTER COLUMN "providerNamespace" DROP DEFAULT;
    ALTER TABLE ${TABLE_NAME}
      ADD CONSTRAINT user_identities_provider_namespace_check CHECK (
        (provider = 'msentra' AND (
          "providerNamespace" = 'entra-consumer'
          OR "providerNamespace" ~ '^entra-org:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        ))
        OR (provider <> 'msentra' AND "providerNamespace" = 'global')
      );
    ALTER TABLE ${TABLE_NAME}
      ADD CONSTRAINT ${NAMESPACED_UNIQUE_NAME}
      UNIQUE (provider, "providerNamespace", "providerUserId");
    CREATE INDEX ${NAMESPACE_INDEX_NAME}
      ON ${TABLE_NAME}(provider, "providerNamespace");
    CREATE UNIQUE INDEX user_identities_provider_email_unique
      ON ${TABLE_NAME}(provider, email)
      WHERE email IS NOT NULL AND provider <> 'msentra';
  `);
}

async function alignSqliteConstraints(knex: Knex): Promise<void> {
  await knex.schema.alterTable(TABLE_NAME, table => {
    table.dropUnique(["provider", "providerUserId"], LEGACY_UNIQUE_NAME);
    table.unique(
      ["provider", "providerNamespace", "providerUserId"],
      { indexName: NAMESPACED_UNIQUE_NAME },
    );
    table.index(["provider", "providerNamespace"], NAMESPACE_INDEX_NAME);
  });
}
