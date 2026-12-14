import { latencyEnabled, observeLatencyQuery } from '../../../../shared/utils/diagnostics/LatencyDiagnostics.js';
import { injectable, inject } from 'inversify';
import type { Knex } from 'knex';
import { DatabaseClient } from '../DatabaseClient.js';
import { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { ConfigService } from '@gaia-framework/config';
import {
  applyKnexMigrationMode,
  type ApplicationMigrations,
  DatabaseMigrationMode,
} from './runKnexMigrations.js';

@injectable()
export class KnexDatabaseClient implements DatabaseClient {
  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.KnexClient) private readonly knexClient: Knex,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService,
    private readonly applyKnexMigrationModeFn: (
      loggerService: LoggerService,
      knexClient: Knex,
      mode: DatabaseMigrationMode,
      application?: ApplicationMigrations,
    ) => Promise<void> = applyKnexMigrationMode,
  ) {}

  private observingQueries = false;

  async connect(): Promise<void> {
    this.loggerService.info('Waiting for database to be ready...');

    await this.waitForDatabase();

    const migrationMode = this.configService.getString(
      "database.migrations.mode",
    ) as DatabaseMigrationMode;
    this.loggerService.info('Connecting to Knex database.', { migrationMode });

    await this.applyKnexMigrationModeFn(
      this.loggerService,
      this.knexClient,
      migrationMode,
      this.configService.getOptional<ApplicationMigrations>("database.migrations.application"),
    );

    if (latencyEnabled(this.loggerService) && !this.observingQueries) {
      this.knexClient.on('query', observeLatencyQuery);
      this.observingQueries = true;
    }

    this.loggerService.info('Knex database connected.', { migrationMode });
  }

  async disconnect(): Promise<void> {
    if (this.observingQueries) {
      this.knexClient.removeListener('query', observeLatencyQuery);
      this.observingQueries = false;
    }

    await this.knexClient.destroy();

    this.loggerService.info('Knex database disconnected.');
  }

  async isReady(): Promise<boolean> {
    try {
      await this.knexClient.raw("SELECT 1");

      return true;
    } catch {
      return false;
    }
  }

  private async waitForDatabase(retries = 10, delayMs = 2000): Promise<void> {
    const knex = this.knexClient;

    for (let i = 0; i < retries; i++) {
      try {
        await knex.raw('SELECT 1');

        this.loggerService.info('Database is reachable.');

        return;
      } catch (err) {
        this.loggerService.warn(
          `Database not ready (attempt ${i + 1}/${retries}), retrying in ${delayMs}ms... Error: ${err instanceof Error ? err.message : String(err)}`
        );

        await new Promise(res => setTimeout(res, delayMs));
      }
    }

    throw new Error('Database not reachable after multiple attempts.');
  }
}
