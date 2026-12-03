import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type { BackendConfig } from '../../../../config/schema.js';
import fg from 'fast-glob';
import { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import knex, { type Knex } from 'knex';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

function resolveLoadExtension(): '.ts' | '.js' {
  return import.meta.url.endsWith('.ts') ? '.ts' : '.js';
}

function getMigrationDirectories(): string[] {
  return fg.sync([
    '../../../../core/infrastructure/persistence/db/knex/migrations/*',
    '../../../../modules/*/infrastructure/persistence/db/knex/migrations/*',
  ], {
    onlyDirectories: true,
    cwd: __dirname,
    absolute: true,
  });
}

export type DatabaseMigrationMode = "auto" | "validate" | "disabled";

export type ApplicationMigrations = NonNullable<BackendConfig["database"]["migrations"]["application"]>;

type MigrationConfigs = [core: Knex.MigratorConfig, application?: Knex.MigratorConfig];

async function migrationConfigs(application?: ApplicationMigrations): Promise<MigrationConfigs> {
  const core = {
    directory: getMigrationDirectories(),
    loadExtensions: [resolveLoadExtension()],
    tableName: "knex_migrations",
  };
  if (!application) return [core];

  const directory = resolve(application.directory);
  const loadExtensions = [".js", ".mjs", ".cjs"];
  const entries = await readdir(directory, { withFileTypes: true });
  if (!entries.some(entry => entry.isFile() && loadExtensions.some(ext => entry.name.endsWith(ext)))) {
    throw new Error(`No JavaScript application migrations found in ${directory}`);
  }

  return [core, { directory, tableName: application.tableName, loadExtensions }];
}

export async function validateKnexMigrations(
  loggerService: LoggerService,
  knexClient: Knex,
  application?: ApplicationMigrations,
): Promise<void> {
  const [core, app] = await migrationConfigs(application);
  await validateMigrationHistory(knexClient, core);
  if (app) await validateMigrationHistory(knexClient, app);

  loggerService.info("Database migration validation completed successfully.");
}

async function validateMigrationHistory(database: Knex, config: Knex.MigratorConfig) {
  const [, pendingMigrations] = await database.migrate.list(config);

  if (pendingMigrations.length > 0) {
    const pendingNames = (pendingMigrations as Array<{ file: string }>)
      .map(migration => migration.file)
      .sort((left, right) => left.localeCompare(right));
    throw new Error(
      `Database schema has ${pendingNames.length} pending migration(s) for ${config.tableName}: ${pendingNames.join(", ")}`,
    );
  }
}

export async function applyKnexMigrationMode(
  loggerService: LoggerService,
  knexClient: Knex,
  mode: DatabaseMigrationMode,
  application?: ApplicationMigrations,
): Promise<void> {
  if (mode === "disabled") {
    loggerService.info("Database migrations are disabled for this process.");
    return;
  }

  if (mode === "validate") {
    await validateKnexMigrations(loggerService, knexClient, application);
    return;
  }

  await runKnexMigrations(loggerService, knexClient, application);
}

async function applyPendingMigrations(logger: LoggerService, database: Knex, [core, app]: MigrationConfigs) {
  async function apply(config: Knex.MigratorConfig) {
    logger.info('Running Knex migrations.', { directory: config.directory, tableName: config.tableName });
    await database.migrate.latest(config);
  }

  await apply(core);
  if (app) await apply(app);
}

async function migratePostgres(logger: LoggerService, database: Knex, configs: MigrationConfigs) {
  // Keep a connection available for the migrations even if the app pool has size one.
  const coordinator = knex({ ...database.client.config, pool: { min: 0, max: 1 } });
  try {
    for (;;) {
      const finished = await coordinator.transaction(async lock => {
        // Waiting transactions must not retain snapshots that block CREATE INDEX
        // CONCURRENTLY. Try once with a simple statement and wait outside the transaction.
        const result = await lock.raw("SELECT pg_try_advisory_xact_lock(hashtext('gaia_database_migrations')) AS acquired");
        if (!result.rows[0].acquired) return false;

        await applyPendingMigrations(logger, database, configs);
        return true;
      }, { isolationLevel: 'read committed' });
      if (finished) return;
      await delay(500); // NOSONAR -- Back off after releasing the transaction before retrying the same lock.
    }
  } finally {
    await coordinator.destroy();
  }
}

export async function runKnexMigrations(loggerService: LoggerService, knexClient: Knex, application?: ApplicationMigrations) {
  try {
    const configs = await migrationConfigs(application);
    if (knexClient.client.config.client === 'pg') {
      await migratePostgres(loggerService, knexClient, configs);
    } else {
      await applyPendingMigrations(loggerService, knexClient, configs);
    }
    loggerService.info('Knex migrations completed successfully!');
  } catch (error) {
    logMigrationFailure(loggerService, error);
    throw error;
  }
}

function logMigrationFailure(logger: LoggerService, error: unknown) {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  if (code === 'ECONNREFUSED') {
    logger.error('❌ Database connection failed!');
    logConnectionAttempts(logger, error);
    logger.error('💡 Please check if your PostgreSQL server is running and accessible at the configured host and port.');
  } else if (code === 'EADDRINUSE') {
    logger.error('❌ Port is already in use! Please check if another process is using the database port.');
  } else {
    logger.error('❌ Migration failed:', error);
  }
}

function logConnectionAttempts(logger: LoggerService, error: unknown) {
  if (!error || typeof error !== 'object' || !('errors' in error) || !Array.isArray(error.errors)) return;
  for (const detail of error.errors) {
    if (detail?.address && detail.port) {
      logger.error(`→ Could not connect to database at ${detail.address}:${detail.port} (${detail.syscall})`);
    }
  }
}
