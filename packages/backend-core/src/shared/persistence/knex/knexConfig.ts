import type { Knex } from 'knex';
import { fileURLToPath } from 'node:url';
import path, { dirname, resolve } from 'node:path';
import fg from 'fast-glob';
import fs from 'node:fs';
import * as tls from 'node:tls';
import type { ConfigService } from '@gaia-framework/config';
import { ConcurrentSqliteClient } from './ConcurrentSqliteClient.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

let cachedMigrationDirectories: string[] | undefined;
let sqliteVecModulePromise: Promise<typeof import('sqlite-vec')> | undefined;

function getMigrationDirectories(): string[] {
  if (cachedMigrationDirectories)
    return cachedMigrationDirectories;

  cachedMigrationDirectories = fg.sync(
    [
      `${fg.convertPathToPattern(resolve(
        __dirname,
        '../../../core/infrastructure/persistence/db/knex/migrations',
      ))}/*`,
      // any one-level module (for example users, devices, or webhooks)
      `${fg.convertPathToPattern(resolve(
        __dirname,
        '../../../modules',
      ))}/*/infrastructure/persistence/db/knex/migrations/*`,
    ],
    { onlyDirectories: true },
  );

  return cachedMigrationDirectories;
}

function resolveLoadExtension(): '.ts' | '.js' {
  return import.meta.url.endsWith('.ts') ? '.ts' : '.js';
}

function createBaseConfig(): Omit<Knex.Config, 'client' | 'connection'> {
  return {
    migrations: {
      directory: getMigrationDirectories(),
      loadExtensions: [resolveLoadExtension()],
    },
  };
}

/* -------------------------------------------------------------------------- */
/*  SQLite helper – load sqlite‑vec if available                               */
/* -------------------------------------------------------------------------- */
function loadSqliteVec() {
  if (!sqliteVecModulePromise) {
    sqliteVecModulePromise = import('sqlite-vec');
  }

  return sqliteVecModulePromise;
}

function configureSqliteConnection(): Required<Knex.PoolConfig>['afterCreate'] {
  return (conn: any, done: (err: Error | null, connection?: any) => void) => {
    try {
      conn.pragma('foreign_keys = ON');
    } catch (error) {
      done(error instanceof Error ? error : new Error(String(error)), conn);

      return;
    }

    void loadSqliteVec()
      .then((sqliteVec) => {
        sqliteVec.load(conn);
        console.log('√ sqlite-vec loaded – vector search enabled');
      })
      .catch((err) => {
        console.warn('↪ sqlite-vec NOT loaded – falling back to brute-force', err);
      })
      .finally(() => {
        done(null, conn);
      });
  };
}

export function createKnexConfig(configService: ConfigService): Record<string, Knex.Config> {
  const baseConfig = createBaseConfig();

  const dbFile = configService.getString('database.sqlite.filename');
  const dbPath = resolveSqlitePath(dbFile);

  const caCertPath = configService.getOptionalString('database.postgres.ssl.caCertPath');
  let extraCa: string | undefined = undefined;

  if (caCertPath && caCertPath !== "") {
    try {
      extraCa = fs.readFileSync(resolve(process.cwd(), caCertPath)).toString();
    } catch (err) {
      console.error(`Failed to load CA certificate from ${caCertPath}:`, err);
      extraCa = undefined;
    }
  }

  const postgresPort = configService.getOptionalNumber('database.postgres.port');

  const sslEnabled = configService.getOptionalBoolean('database.postgres.ssl.enabled');
  const rejectUnauthorized = configService.getOptionalBoolean('database.postgres.ssl.rejectUnauthorized') !== false;

  return {
    sqlite: {
      client: ConcurrentSqliteClient,
      connection: {
        filename: dbPath,
      },
      pool: {
        afterCreate: configureSqliteConnection(),
      },
      useNullAsDefault: true,
      ...baseConfig,
    },
    pg: {
      client: 'pg',
      connection: {
        host: configService.getOptionalString('database.postgres.host'),
        database: configService.getOptionalString('database.postgres.database'),
        user: configService.getOptionalString('database.postgres.user'),
        password: configService.getOptionalString('database.postgres.password'),
        ssl: sslEnabled
          ? {
            rejectUnauthorized,
            ...(extraCa
              ? {
                ca: [...tls.rootCertificates, extraCa].join('\n')
              }
              : undefined
            ),
          }
          : undefined,
        ...(postgresPort ? { port: postgresPort } : {})
      },
      pool: { min: 2, max: 10 },
      ...baseConfig,
    },
  };
}

function resolveSqlitePath(filename: string): string {
  if (filename === ':memory:' || path.isAbsolute(filename))
    return filename;

  return path.join('data', filename);
}
