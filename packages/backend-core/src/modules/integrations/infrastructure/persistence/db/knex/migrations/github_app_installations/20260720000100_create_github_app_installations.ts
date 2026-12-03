import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable("github_app_installations", table => {
    table.string("appProfile").notNullable();
    table.string("providerInstallationId").notNullable();
    table.string("providerAccountId").notNullable();
    table.string("providerAccountLogin").notNullable();
    table.string("providerAccountType").notNullable();
    table.string("repositorySelection").notNullable();
    table.text("permissionsJson").notNullable().defaultTo("{}");
    table.string("status").notNullable().defaultTo("active");
    table.timestamp("statusChangedAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("installedAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("suspendedAt").nullable();
    table.timestamp("deletedAt").nullable();
    table.timestamp("lastVerifiedAt").nullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.primary(["appProfile", "providerInstallationId"]);
    table.index(["appProfile", "status"], "github_app_installations_profile_status_idx");
    table.index(["providerAccountId"], "github_app_installations_account_idx");
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("github_app_installations");
}
