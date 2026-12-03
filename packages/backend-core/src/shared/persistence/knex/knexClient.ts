import knex, { Knex } from 'knex';
import fs from 'node:fs';
import path from 'node:path';
import type { ConfigService } from '@gaia-framework/config';
import { createKnexConfig } from './knexConfig.js';

export function createKnexClient(configService: ConfigService): Knex {
  const dbType = configService.getString('database.type');
  const configByType = createKnexConfig(configService);
  const selectedConfig = (configByType as any)[dbType] as Knex.Config | undefined;

  if (!selectedConfig) {
    throw new Error(
      `No knex configuration found for database type "${dbType}". Supported types: ${Object.keys(configByType).join(', ')}.`
    );
  }

  if (
    dbType === 'sqlite' &&
    selectedConfig.connection &&
    typeof selectedConfig.connection === 'object' &&
    'filename' in selectedConfig.connection
  ) {
    const filename = selectedConfig.connection.filename;
    if (filename !== ':memory:') {
      const dir = path.dirname(filename);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    }
  }

  return knex(selectedConfig);
}