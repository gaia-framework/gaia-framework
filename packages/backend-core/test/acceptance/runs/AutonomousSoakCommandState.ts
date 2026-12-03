import assert from 'node:assert/strict';
import { workspaceCommandHash } from '../../../src/shared/utils/workspaceCommandIdentity.ts';
import { dockerCommand } from './AutonomousWorkspaceDocker.ts';
import { SOAK_DRIVER_PATH } from './AutonomousSoakWorkload.ts';

export interface CompletedSoakCommand {
  commandId: string;
  requestHash: string;
  status: 'completed';
  exitCode: 0;
}

interface JournalObservation {
  version?: number;
  id?: string;
  requestHash?: string;
  status?: string;
  response?: { id?: string; action?: string; success?: boolean;
    payload?: { exitCode?: number; timedOut?: boolean; cancelled?: boolean } };
}

/**
 * Read the executor's durable completion record, never its process-local active map.
 * A finished workload file alone precedes shell exit and journal fsync/rename.
 */
export async function readCompletedSoakCommand(
  runnerId: string,
  inspect: typeof dockerCommand = dockerCommand,
): Promise<CompletedSoakCommand | undefined> {
  // These spellings all refer to the supplied workspace root. The shell command
  // and async flag must still match exactly; sync polls and cat output cannot pass.
  const hashes = [undefined, '', '.', './', '/workspace', '/workspace/'].map(cwd => workspaceCommandHash('exec', {
    command: `node ${SOAK_DRIVER_PATH}`, async: true, cwd,
  }));
  const output = await inspect(['exec', '-i', runnerId, 'node', '--input-type=module', '-'], `
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
const directory = join(process.env.WORKSPACE_STATE_DIR, 'commands');
const expected = new Set(${JSON.stringify(hashes)});
const matches = [];
for (const name of await readdir(directory)) {
  if (!/^[a-f0-9]{64}\\.json$/.test(name)) continue;
  const record = JSON.parse(await readFile(join(directory, name), 'utf8'));
  if (!expected.has(record.requestHash)) continue;
  assert.equal(name, createHash('sha256').update(record.id).digest('hex') + '.json', 'Soak journal identity mismatch');
  const response = record.response;
  matches.push({ version: record.version, id: record.id, requestHash: record.requestHash, status: record.status,
    response: response && { id: response.id, action: response.action, success: response.success,
      payload: response.payload && { exitCode: response.payload.exitCode, timedOut: response.payload.timedOut,
        cancelled: response.payload.cancelled } } });
}
console.log(JSON.stringify(matches));
`);
  const records = JSON.parse(output) as JournalObservation[];
  assert(Array.isArray(records) && records.length <= 1, 'The exact async soak driver must have at most one command journal record');
  const record = records[0];
  if (!record) return undefined;
  assert(record.version === 1 && typeof record.id === 'string' && hashes.includes(record.requestHash ?? ''), 'Invalid soak command journal identity');
  if (record.status === 'started') return undefined;
  assert.equal(record.status, 'completed', 'The async soak command must have a durable terminal record');
  const response = record.response;
  assert(response?.id === record.id && response.action === 'exec' && response.success === true,
    'The exact async command must have its own successful persisted shell response');
  assert(response.payload?.exitCode === 0 && response.payload.timedOut === false && response.payload.cancelled === false,
    'The async soak process must exit successfully before executor replacement');
  return { commandId: record.id, requestHash: record.requestHash!, status: 'completed', exitCode: 0 };
}
