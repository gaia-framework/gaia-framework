import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { open, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import createKnex, { type Knex } from 'knex';

/** Full owned fixture database dump; not a production database or global-role backup. */
export async function restoreMachineRunDatabase(input: {
  db: Knex; environment: Record<string, string>; containerId: string; directory: string;
}): Promise<{ db: Knex; database: string; tables: number; rows: number }> {
  assert.match(input.containerId, /^[a-f0-9]{64}$/);
  const database = 'gaia_restored_' + randomUUID().replaceAll('-', '');
  const source = input.environment.POSTGRES_DATABASE_NAME, user = input.environment.POSTGRES_USER;
  for (const name of [database, source, user]) assert.match(name, /^[a-z][a-z0-9_]{0,62}$/);
  const before = await databaseFingerprint(input.db);
  await writeFile(join(input.directory, 'database-before.json'), JSON.stringify(before, null, 2), { mode: 0o600 });
  await input.db.destroy();
  await databaseCommand(['exec', input.containerId, 'pg_dump', '-U', user, '-d', source, '--format=custom'], input.directory, 'database.dump');
  await databaseCommand(['exec', input.containerId, 'psql', '-U', user, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c',
    `ALTER DATABASE "${source}" WITH ALLOW_CONNECTIONS false`], input.directory, 'source-retired.log');
  await databaseCommand(['exec', input.containerId, 'createdb', '-U', user, '--template=template0', database], input.directory, 'database-created.log');
  await databaseCommand(['exec', '-i', input.containerId, 'pg_restore', '-U', user, '-d', database, '--exit-on-error', '--single-transaction'],
    input.directory, 'database-restored.log', join(input.directory, 'database.dump'));
  const db = createKnex({
    client: 'pg', connection: {
      host: input.environment.POSTGRES_DATABASE_URL,
      port: Number(input.environment.POSTGRES_PORT), user, password: input.environment.POSTGRES_PASSWORD, database
    }, pool: { min: 0, max: 2 }
  });
  try {
    const after = await databaseFingerprint(db);
    await writeFile(join(input.directory, 'database-after.json'), JSON.stringify(after, null, 2), { mode: 0o600 });
    assert.deepEqual(after, before, 'Every application table/row, sequence and column/index definition must restore exactly');
    const retired = await db('pg_database').where({ datname: source }).first('datallowconn');
    assert.equal(retired.datallowconn, false);
    assert.equal(Number((await db('pg_stat_activity').where({ datname: source }).count('* as count').first())?.count), 0);
    return { db, database, tables: before.tables.length, rows: before.tables.reduce((sum, table) => sum + table.rows, 0) };
  } catch (error) {
    await db.destroy();
    throw error;
  }
}

async function databaseFingerprint(db: Knex) {
  const names: Array<{ schemaname: string; tablename: string }> = await db('pg_tables').select('schemaname', 'tablename')
    .whereNot('schemaname', 'like', 'pg_%').whereNot('schemaname', 'information_schema').orderBy(['schemaname', 'tablename']);
  const tables = [];
  for (const table of names) {
    const result = await db.raw('SELECT row_to_json(t)::text AS row FROM ??.?? AS t ORDER BY row_to_json(t)::text', [table.schemaname, table.tablename]);
    const rows = result.rows as Array<{ row: string }>;
    tables.push({ ...table, rows: rows.length, sha256: hash(rows.map(row => row.row)) });
  }
  const schemas = [...new Set(names.map(table => table.schemaname))];
  const columns = await db('information_schema.columns').whereIn('table_schema', schemas).select('table_schema', 'table_name', 'column_name', 'ordinal_position', 'column_default', 'is_nullable', 'udt_schema', 'udt_name').orderBy(['table_schema', 'table_name', 'ordinal_position']);
  const indexes = await db('pg_indexes').whereIn('schemaname', schemas).select('*').orderBy(['schemaname', 'tablename', 'indexname']);
  const sequenceNames: Array<{ schemaname: string; sequencename: string }> = await db('pg_sequences').whereIn('schemaname', schemas).select('schemaname', 'sequencename').orderBy(['schemaname', 'sequencename']);
  const sequences = [];
  for (const sequence of sequenceNames) {
    const value = await db.raw('SELECT last_value::text, is_called FROM ??.??', [sequence.schemaname, sequence.sequencename]);
    sequences.push({ ...sequence, ...value.rows[0] });
  }

  return { tables, columnSha256: hash(columns), indexSha256: hash(indexes), sequences };
}

function hash(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }

/** Controlled acceptance hosts use these protected vendor/OS installations, never inherited PATH lookup. */
export function machineRunHostExecutable(tool: 'docker' | 'tar'): string {
  if (process.platform === 'win32') {
    return tool === 'docker' ? 'C:/Program Files/Docker/Docker/resources/bin/docker.exe' : 'C:/Windows/System32/tar.exe';
  }
  if (process.platform === 'linux') return '/usr/bin/' + tool;
  throw new Error('Machine restore acceptance requires a supported host tool installation');
}

export async function databaseCommand(args: string[], directory: string, outputName: string, inputPath?: string): Promise<void> {
  const output = await open(join(directory, outputName), 'wx', 0o600);
  const errors = await open(join(directory, outputName + '.stderr'), 'wx', 0o600);
  const input = inputPath ? await open(inputPath, 'r') : undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(machineRunHostExecutable('docker'), args, { windowsHide: true, stdio: [input?.fd ?? 'ignore', output.fd, errors.fd] });
      const timeout = setTimeout(() => {
        child.kill();
        reject(new Error('Owned database command timed out'));
      }, 120_000);
      child.once('error', error => {
        clearTimeout(timeout);
        reject(error);
      });
      child.once('exit', code => {
        clearTimeout(timeout);
        code === 0 ? resolve() : reject(new Error('Owned database command failed: ' + outputName));
      });
    });
    await output.sync();
  } finally { await Promise.all([output.close(), errors.close(), input?.close()]); }
}
