import assert from 'node:assert/strict';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { readSubagentRecoveryDiagnostics } from './SubagentRecoveryDiagnostics.ts';
import { subagentFailureLocations } from './SubagentFailureDiagnostics.ts';

type Metadata = Awaited<ReturnType<typeof readSubagentRecoveryDiagnostics>>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Allowlisted canonical metadata only; no provider input, checkpoint payload or raw log survives. */
export function sanitizeSubagentCampaignMetadata(metadata: Metadata) {
  return {
    at: metadata.at,
    leaseDurationMs: metadata.leaseDurationMs,
    recoveryIntervalMs: metadata.recoveryIntervalMs,
    run: select(metadata.run, ['id', 'status', 'statusDetail', 'engineExecutionId', 'updatedAt']),
    lease: select(metadata.lease, ['ownerId', 'expiresAt', 'lastRenewedAt']),
    checkpoint: select(metadata.checkpoint, ['id', 'kind', 'status', 'provider', 'baseMessageCount', 'createdAt', 'updatedAt', 'consumedAt']),
    root: select(metadata.root, ['rootRunId', 'maxConcurrent', 'activeCount', 'totalCount', 'admissionCount']),
  };
}

function select(value: unknown, keys: string[]): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') return undefined;

  const source = value as Record<string, unknown>;

  return Object.fromEntries(keys.flatMap(key => {
    const item = source[key];
    const safe = item === null || (typeof item === 'number' && Number.isFinite(item))
      || (typeof item === 'string' && /^[A-Za-z0-9_.:+-]{1,240}$/.test(item));

    if (safe) return [[key, item]];

    return item instanceof Date ? [[key, item.toISOString()]] : [];
  }));
}

export function sanitizedSubagentWorkerTail(logs: string): string[] {
  return logs.slice(-6000).split('\n').flatMap(line => {
    const marker = /^(?:Synthetic fixture (?:loading backend modules|loaded backend modules|preparing API|prepared runtime|runtime ready)|Synthetic execution failure|Synthetic cause)/.exec(line);
    const frame = /[/\\]([A-Za-z0-9_-]+\.(?:ts|js)):(\d+):(\d+)/.exec(line);

    if (marker) {
      return [marker[0]];
    }
    if (frame) {
      return [`${frame[1]}:${frame[2]}:${frame[3]}`];
    }
    return [];
  }).slice(-32);
}

/** Snapshot the current cohort before disposal, bounded to 112 IDs and about 30 seconds. */
export async function captureSubagentCampaignFailure(input: {
  directory: string; runIds: ReadonlySet<string>; workerTail: string;
  readMetadata: (runId: string) => Promise<Metadata>;
}) {
  const ids = [...input.runIds];

  assert(ids.length <= 112 && ids.every(id => uuid.test(id)), 'Only the bounded current cohort may be diagnosed');
  assert.equal(dirname(resolve(input.directory)), resolve(tmpdir()));
  assert(basename(input.directory).startsWith('gaia-subagent-integration-'));
  const deadline = Date.now() + 20_000;
  const runs = [];

  for (let offset = 0; offset < ids.length && Date.now() < deadline; offset += 8) {
    runs.push(...await Promise.all(ids.slice(offset, offset + 8).map(async runId => {
      const markers = await providerMarkers(input.directory, runId);

      try {
        return {
          runId,
          ...sanitizeSubagentCampaignMetadata(await boundedMetadata(input.readMetadata(runId))),
          markers
        };
      }
      catch (error) {
        return { runId, unavailable: subagentFailureLocations(error), markers };
      }
    })));
  }

  const output = {
    at: new Date().toISOString(),
    selectedCount: ids.length,
    observedCount: runs.length,
    workerTail: sanitizedSubagentWorkerTail(input.workerTail),
    runs
  };

  await writeFile(join(input.directory, 'deployment-failure.json'), JSON.stringify(output, null, 2));

  return output;
}

async function boundedMetadata(metadata: Promise<Metadata>): Promise<Metadata> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([metadata, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Campaign metadata observation deadline exceeded')), 10_000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function providerMarkers(directory: string, runId: string) {
  return Promise.all(['enter', 'exit'].map(async phase => {
    try {
      const path = join(directory, `parallel-${phase}-${runId}.json`);

      assert((await stat(path)).size <= 2048);
      const marker: unknown = JSON.parse(await readFile(path, 'utf8'));

      return { phase, ...select(marker, ['runId', 'workerId', 'pid', 'enteredAt', 'exitedAt']) };
    } catch {
      return { phase, absentOrUnavailable: true };
    }
  }));
}
