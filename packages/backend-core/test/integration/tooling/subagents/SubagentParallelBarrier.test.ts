import assert from 'node:assert/strict';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { enterSubagentParallelBarrier } from '../../subagents/support/barriers/SubagentParallelBarrier.ts';

describe('Synthetic provider parallel barrier boundaries', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gaia-subagent-integration-'));
  });
  afterEach(async () => {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert(basename(directory).startsWith('gaia-subagent-integration-'));

    await rm(directory, { recursive: true, force: true });
  });

  it('times out held calls without fabricating a release or provider exit', async () => {
    const runId = randomUUID();

    await assert.rejects(enterSubagentParallelBarrier(directory, runId, undefined, 10), /bounded parallel release/);

    await assert.rejects(access(join(directory, 'parallel-release')));
    await assert.rejects(access(join(directory, `parallel-exit-${runId}.json`)));
  });

  it('honors cancellation and rejects non-owned paths and invalid Run identifiers', async () => {
    const cancellation = new AbortController();
    const runId = randomUUID();

    cancellation.abort(new Error('test cancelled'));

    await assert.rejects(enterSubagentParallelBarrier(directory, runId, cancellation.signal), /test cancelled/);
    await assert.rejects(enterSubagentParallelBarrier(directory, runId), { code: 'EEXIST' });
    await assert.rejects(enterSubagentParallelBarrier(tmpdir(), randomUUID()));
    await assert.rejects(enterSubagentParallelBarrier(directory, '../outside'));
  });
});
