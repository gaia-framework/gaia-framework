import assert from 'node:assert/strict';
import { access, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { SubagentProgressService } from '../../../../../src/core/application/services/subagents/SubagentProgressService.js';

/** Holds real report replies after publication so the observer can verify interim updates. */
export class SubagentReportReplyGate {
  constructor(private readonly directory: string, private readonly timeoutMs = 240_000) {
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert(basename(directory).startsWith('gaia-subagent-integration-'));
    assert(Number.isSafeInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= 300_000);
  }

  async arm(): Promise<void> {
    await rm(join(this.directory, 'report-replies-released'), { force: true });
    await writeFile(join(this.directory, 'report-replies-armed'), 'armed');
  }

  async release(): Promise<void> {
    await writeFile(join(this.directory, 'report-replies-released'), 'released');
  }

  async wait(childRunId: string, signal?: AbortSignal): Promise<void> {
    assert(/^[a-f0-9-]{36}$/.test(childRunId));

    if (!await exists(join(this.directory, 'report-replies-armed'))) return;

    await writeFile(join(this.directory, `report-reply-held-${childRunId}`), 'held');
    const deadline = Date.now() + this.timeoutMs;

    while (true) {
      signal?.throwIfAborted();

      if (await exists(join(this.directory, 'report-replies-released'))) return;

      if (Date.now() >= deadline) throw new Error('Report reply gate exceeded its bounded release deadline');

      await delay(25, undefined, { signal });
    }
  }
}

export function installSubagentReportReplyGate(service: Pick<SubagentProgressService, 'report'>, directory: string): () => void {
  const gate = new SubagentReportReplyGate(directory);
  const stopping = new AbortController();
  const report = service.report.bind(service);

  service.report = async (...args) => {
    const result = await report(...args);

    await gate.wait(result.childRunId, stopping.signal);

    return result;
  };

  return () => stopping.abort(new DOMException('Fixture report gate stopped', 'AbortError'));
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);

    return true;
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;

    throw error;
  }
}
