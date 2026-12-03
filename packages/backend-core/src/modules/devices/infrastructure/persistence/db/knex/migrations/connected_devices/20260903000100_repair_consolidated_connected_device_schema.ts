import type { Knex } from "knex";

const DEFAULT_COMMAND_HASH = "0".repeat(64);

export async function up(knex: Knex): Promise<void> {
  if (!await knex.schema.hasTable("connected_devices")) return;

  await addColumnIfAbsent(knex, "connected_device_connections", "transport", table => {
    table.string("transport").notNullable().defaultTo("local_agent_websocket").index();
  });

  await addColumnIfAbsent(knex, "connected_device_credentials", "transport", table => {
    table.string("transport").notNullable().defaultTo("local_agent_websocket").index();
  });
  await addColumnIfAbsent(knex, "connected_device_credentials", "brokerCredentialId", table => {
    table.string("brokerCredentialId").unique();
  });
  await addColumnIfAbsent(knex, "connected_device_credentials", "activationStatus", table => {
    table.string("activationStatus", 24).notNullable().defaultTo("active").index();
  });
  await addColumnIfAbsent(knex, "connected_device_credentials", "activatedAt", table => {
    table.timestamp("activatedAt");
  });
  await addColumnIfAbsent(knex, "connected_device_credentials", "brokerRevokedAt", table => {
    table.timestamp("brokerRevokedAt");
  });
  await addColumnIfAbsent(knex, "connected_device_credentials", "brokerProvider", table => {
    table.string("brokerProvider", 40).nullable().index();
  });
  await addColumnIfAbsent(knex, "connected_device_credentials", "brokerAuthenticationMethod", table => {
    table.string("brokerAuthenticationMethod", 40).nullable();
  });
  await addColumnIfAbsent(knex, "connected_device_credentials", "brokerCertificateThumbprint", table => {
    table.string("brokerCertificateThumbprint", 64).nullable().index();
  });
  await addColumnIfAbsent(knex, "connected_device_credentials", "brokerCertificateExpiresAt", table => {
    table.timestamp("brokerCertificateExpiresAt").nullable().index();
  });
  await addColumnIfAbsent(knex, "connected_device_credentials", "brokerResourceId", table => {
    table.string("brokerResourceId", 512).nullable();
  });

  await addColumnIfAbsent(knex, "connected_device_enrollments", "requestedTransport", table => {
    table.string("requestedTransport").notNullable().defaultTo("local_agent_websocket").index();
  });

  await widenSourceEventId(knex);
  await ensureCommandTable(knex);
  await ensureArtifactTables(knex);
}

// This repair only restores canonical schema that the original migration now owns.
// Rolling it back must not delete production command or artifact data.
export function down(_knex: Knex): Promise<void> {
  return Promise.resolve();
}

async function widenSourceEventId(knex: Knex): Promise<void> {
  if (
    knex.client.config.client !== "pg"
    || !await knex.schema.hasTable("connected_device_events")
    || !await knex.schema.hasColumn("connected_device_events", "sourceEventId")
  ) return;

  const column = await knex("connected_device_events").columnInfo("sourceEventId");
  if (column.type !== "uuid") return;

  await knex.raw(`
    ALTER TABLE "connected_device_events"
    ALTER COLUMN "sourceEventId" TYPE varchar(128)
    USING "sourceEventId"::text
  `);
}

async function ensureCommandTable(knex: Knex): Promise<void> {
  if (!await knex.schema.hasTable("connected_device_commands")) {
    if (await knex.schema.hasTable("connected_device_embedded_commands")) {
      await knex.schema.renameTable("connected_device_embedded_commands", "connected_device_commands");
    } else {
      await createCommandTable(knex);
    }
  }

  await addColumnIfAbsent(knex, "connected_device_commands", "transport", table => {
    table.string("transport").notNullable().defaultTo("embedded_http").index();
  });
  await addColumnIfAbsent(knex, "connected_device_commands", "commandHash", table => {
    table.string("commandHash", 64).notNullable().defaultTo(DEFAULT_COMMAND_HASH);
  });
  await addColumnIfAbsent(knex, "connected_device_commands", "outcomeCertainty", table => {
    table.string("outcomeCertainty").notNullable().defaultTo("known").index();
  });
  await addColumnIfAbsent(knex, "connected_device_commands", "dispatchedAt", table => {
    table.timestamp("dispatchedAt");
  });
  await addColumnIfAbsent(knex, "connected_device_commands", "receivedAt", table => {
    table.timestamp("receivedAt");
  });
  await addColumnIfAbsent(knex, "connected_device_commands", "cancellationRequestedAt", table => {
    table.timestamp("cancellationRequestedAt").index();
  });
  await addColumnIfAbsent(knex, "connected_device_commands", "cancellationLeaseExpiresAt", table => {
    table.timestamp("cancellationLeaseExpiresAt").index();
  });
  await addColumnIfAbsent(knex, "connected_device_commands", "cancellationDispatchedAt", table => {
    table.timestamp("cancellationDispatchedAt");
  });
  await addColumnIfAbsent(knex, "connected_device_commands", "cancellationAcknowledgedAt", table => {
    table.timestamp("cancellationAcknowledgedAt").index();
  });
  await addColumnIfAbsent(knex, "connected_device_commands", "cancellationAcknowledgmentStatus", table => {
    table.string("cancellationAcknowledgmentStatus", 32);
  });
  await addColumnIfAbsent(knex, "connected_device_commands", "cancellationAttemptCount", table => {
    table.integer("cancellationAttemptCount").notNullable().defaultTo(0);
  });

  await addIndexIfAbsent(
    knex,
    "connected_device_commands",
    "connected_device_commands_dispatch_idx",
    ["transport", "status", "expiresAt"],
  );
  await addIndexIfAbsent(
    knex,
    "connected_device_commands",
    "connected_device_commands_cancel_idx",
    ["transport", "cancellationRequestedAt", "cancellationAcknowledgedAt"],
  );
}

async function createCommandTable(knex: Knex): Promise<void> {
  await knex.schema.createTable("connected_device_commands", table => {
    table.uuid("id").primary();
    addStringColumn(table, "userId", { required: true, indexed: true });
    addUuidReference(table, "deviceId", "connected_devices", "CASCADE", true);
    addUuidReference(table, "actionAuditId", "connected_device_action_audits", "SET NULL");
    addStringColumn(table, "action", { required: true, indexed: true });
    addJsonColumn(knex, table, "payload");
    addStringColumn(table, "requiredPermission", { required: true });
    addStringColumn(table, "transport", { required: true, indexed: true, defaultValue: "embedded_http" });
    addStringColumn(table, "commandHash", { length: 64, required: true, defaultValue: DEFAULT_COMMAND_HASH });
    addStringColumn(table, "outcomeCertainty", { required: true, indexed: true, defaultValue: "known" });
    addStringColumn(table, "status", { required: true, indexed: true });
    addStringColumn(table, "idempotencyKey", { indexed: true });
    addTimestampColumn(table, "leaseExpiresAt", { indexed: true });
    addTimestampColumn(table, "expiresAt", { required: true, indexed: true });
    addIntegerColumn(table, "attemptCount", { required: true, defaultValue: 0 });
    addIntegerColumn(table, "cancellationAttemptCount", { required: true, defaultValue: 0 });
    for (const name of ["dispatchedAt", "receivedAt", "cancellationDispatchedAt", "deliveredAt"] as const) {
      addTimestampColumn(table, name);
    }
    for (const name of ["cancellationRequestedAt", "cancellationLeaseExpiresAt", "cancellationAcknowledgedAt", "completedAt"] as const) {
      addTimestampColumn(table, name, { indexed: true });
    }
    addStringColumn(table, "cancellationAcknowledgmentStatus", { length: 32 });
    addJsonColumn(knex, table, "resultPayload");
    table.text("lastError");
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.index(["userId", "deviceId", "status", "expiresAt"], "connected_device_embedded_commands_delivery_idx");
    table.index(["transport", "status", "expiresAt"], "connected_device_commands_dispatch_idx");
    table.index(
      ["transport", "cancellationRequestedAt", "cancellationAcknowledgedAt"],
      "connected_device_commands_cancel_idx",
    );
  });
}

async function ensureArtifactTables(knex: Knex): Promise<void> {
  if (!await knex.schema.hasTable("connected_device_artifact_transfers")) {
    await knex.schema.createTable("connected_device_artifact_transfers", table => {
      table.string("id", 128).primary();
      addStringColumn(table, "userId", { required: true, indexed: true });
      addUuidReference(table, "deviceId", "connected_devices", "CASCADE", true);
      addUuidReference(table, "connectionId", "connected_device_connections", "SET NULL");
      addStringColumn(table, "transport", { required: true, indexed: true });
      addStringColumn(table, "purpose", { length: 128, required: true });
      addStringColumn(table, "contentType", { length: 160, required: true });
      addBigIntegerColumn(table, "size", { required: true });
      addStringColumn(table, "sha256", { length: 64, required: true });
      addStringColumn(table, "status", { length: 32, required: true, indexed: true });
      addStringColumn(table, "parentType", { length: 32, required: true });
      addStringColumn(table, "parentId", { length: 128, required: true, indexed: true });
      addIntegerColumn(table, "nextSequence", { required: true, defaultValue: 0 });
      addBigIntegerColumn(table, "receivedBytes", { required: true, defaultValue: 0 });
      addStringColumn(table, "stagingPrefix", { length: 512, required: true });
      addStringColumn(table, "stagedMediaId", { indexed: true });
      addStringColumn(table, "mediaId", { indexed: true });
      addTimestampColumn(table, "mediaPublishedAt", { indexed: true });
      table.text("lastError");
      addTimestampColumn(table, "expiresAt", { required: true, indexed: true });
      addTimestampColumn(table, "completedAt");
      table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
      table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
      table.index(["deviceId", "status", "expiresAt"], "connected_device_artifact_transfers_active_idx");
    });
  }

  if (!await knex.schema.hasTable("connected_device_artifact_chunks")) {
    await knex.schema.createTable("connected_device_artifact_chunks", table => {
      addStringReference(table, "transferId", 128, "connected_device_artifact_transfers", "CASCADE");
      addIntegerColumn(table, "sequence", { required: true });
      addBigIntegerColumn(table, "offset", { required: true });
      addIntegerColumn(table, "byteCount", { required: true });
      addStringColumn(table, "sha256", { length: 64, required: true });
      addStringColumn(table, "storageBucket", { length: 255, required: true });
      addStringColumn(table, "storageKey", { length: 1024, required: true });
      table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
      table.primary(["transferId", "sequence"]);
    });
  }
}

interface ColumnOptions {
  length?: number;
  required?: boolean;
  indexed?: boolean;
  defaultValue?: string | number;
}

function configureColumn(column: Knex.ColumnBuilder, options: ColumnOptions): Knex.ColumnBuilder {
  if (options.required) column.notNullable();
  if (options.defaultValue !== undefined) column.defaultTo(options.defaultValue);
  if (options.indexed) column.index();
  return column;
}

function addStringColumn(
  table: Knex.CreateTableBuilder,
  name: string,
  options: ColumnOptions = {},
): Knex.ColumnBuilder {
  return configureColumn(options.length ? table.string(name, options.length) : table.string(name), options);
}

function addIntegerColumn(
  table: Knex.CreateTableBuilder,
  name: string,
  options: ColumnOptions = {},
): Knex.ColumnBuilder {
  return configureColumn(table.integer(name), options);
}

function addBigIntegerColumn(
  table: Knex.CreateTableBuilder,
  name: string,
  options: ColumnOptions = {},
): Knex.ColumnBuilder {
  return configureColumn(table.bigInteger(name), options);
}

function addTimestampColumn(
  table: Knex.CreateTableBuilder,
  name: string,
  options: ColumnOptions = {},
): Knex.ColumnBuilder {
  return configureColumn(table.timestamp(name), options);
}

function addUuidReference(
  table: Knex.CreateTableBuilder,
  name: string,
  targetTable: string,
  onDelete: string,
  required = false,
): void {
  configureColumn(table.uuid(name), { required, indexed: true })
    .references("id").inTable(targetTable).onDelete(onDelete);
}

function addStringReference(
  table: Knex.CreateTableBuilder,
  name: string,
  length: number,
  targetTable: string,
  onDelete: string,
): void {
  table.string(name, length).notNullable().references("id").inTable(targetTable).onDelete(onDelete);
}

function addJsonColumn(knex: Knex, table: Knex.CreateTableBuilder, name: string): Knex.ColumnBuilder {
  return knex.client.config.client === "pg" ? table.jsonb(name) : table.json(name);
}

async function addColumnIfAbsent(
  knex: Knex,
  tableName: string,
  columnName: string,
  addColumn: (table: Knex.CreateTableBuilder) => void,
): Promise<void> {
  if (!await knex.schema.hasTable(tableName) || await knex.schema.hasColumn(tableName, columnName)) return;
  await knex.schema.alterTable(tableName, addColumn);
}

async function addIndexIfAbsent(
  knex: Knex,
  tableName: string,
  indexName: string,
  columns: string[],
): Promise<void> {
  if (!await knex.schema.hasTable(tableName)) return;
  const present = await Promise.all(columns.map(column => knex.schema.hasColumn(tableName, column)));
  if (present.includes(false)) return;
  // Catching a duplicate-index error still aborts PostgreSQL's migration transaction.
  await knex.raw(
    `CREATE INDEX IF NOT EXISTS ?? ON ?? (${columns.map(() => "??").join(", ")})`,
    [indexName, tableName, ...columns],
  );
}
