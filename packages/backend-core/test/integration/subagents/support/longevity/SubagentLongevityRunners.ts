import assert from 'node:assert/strict';
import { appendFile, open } from 'node:fs/promises';
import { join } from 'node:path';
import type { WorkspaceRunnerProviderService } from '../../../../../src/modules/workspaces/domain/ports/providers/WorkspaceRunnerProviderService.js';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const runnerId = /^[a-f0-9]{64}$/;
const maximumBytes = 65_536;
const maximumRecords = 128;
const receiptFile = 'longevity-workspace-runners.jsonl';
export interface LongevityWorkspaceRunner { workspaceId: string; runnerId: string }

/** Observe the actual singleton provider response, including failed responses with real created compute. */
export function observeLongevityWorkspaceStarts(provider: Pick<WorkspaceRunnerProviderService, 'startWorkspace'>, directory: string): void {
  const start = provider.startWorkspace.bind(provider);

  provider.startWorkspace = async args => {
    const result = await start(args);

    if (result.runnerId !== '') {
      const observation = validateRunner({ workspaceId: args.runId, runnerId: result.runnerId });

      await appendFile(join(directory, receiptFile), JSON.stringify(observation) + '\n');
    }

    return result;
  };
}

export async function readLongevityWorkspaceRunners(directory: string): Promise<LongevityWorkspaceRunner[]> {
  const file = await open(join(directory, receiptFile), 'r');

  try {
    const bytes = Buffer.alloc(maximumBytes + 1);
    let length = 0;

    while (length < bytes.length) {
      const read = await file.read(bytes, length, bytes.length - length, null);

      if (read.bytesRead === 0) break;

      length += read.bytesRead;
    }

    assert(length <= maximumBytes, 'Workspace runner evidence exceeds its byte bound');

    return decodeLongevityWorkspaceRunners(bytes.subarray(0, length));
  } finally {
    await file.close();
  }
}

export function decodeLongevityWorkspaceRunners(bytes: Uint8Array): LongevityWorkspaceRunner[] {
  assert(bytes.byteLength <= maximumBytes, 'Workspace runner evidence exceeds its byte bound');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);

  if (!text) return [];

  assert(text.endsWith('\n'), 'Workspace runner evidence must contain complete records');
  const lines = text.slice(0, -1).split('\n');

  assert(lines.length <= maximumRecords, 'Workspace runner evidence exceeds its record bound');

  return lines.map(line => validateRunner(JSON.parse(line)));
}

function validateRunner(value: unknown): LongevityWorkspaceRunner {
  assert(value && typeof value === 'object');
  const item = value as LongevityWorkspaceRunner;

  assert.deepEqual(Object.keys(item).sort(), ['runnerId', 'workspaceId']);
  assert(typeof item.workspaceId === 'string' && uuid.test(item.workspaceId), 'Canonical workspace UUID required');
  assert(typeof item.runnerId === 'string' && runnerId.test(item.runnerId), 'Exact nonempty Docker runner ID required');

  return { workspaceId: item.workspaceId, runnerId: item.runnerId };
}

/** All historical compute plus canonical names must be absent, even after terminal rows cleared their IDs. */
export function assertLongevityWorkspaceRunnersGone(inventory: ReadonlyArray<{ id: string; priorRunnerId?: string | null }>,
  observations: LongevityWorkspaceRunner[], containers: ReadonlyArray<{ id: string; name: string }>, expectedOriginal?: LongevityWorkspaceRunner) {
  const owned = new Set(inventory.map(item => item.id));

  for (const id of owned)
    assert(uuid.test(id), 'Canonical owned workspace UUID required');

  const historical = new Map<string, string>();

  for (const raw of observations) {
    const item = validateRunner(raw);

    assert(owned.has(item.workspaceId), 'Observed runner must belong to the complete owned workspace inventory');
    assert(!historical.has(item.runnerId) || historical.get(item.runnerId) === item.workspaceId, 'One runner cannot belong to different workspaces');
    historical.set(item.runnerId, item.workspaceId);
  }

  if (expectedOriginal) {
    const expected = validateRunner(expectedOriginal);

    assert(historical.get(expected.runnerId) === expected.workspaceId, 'The exact original readiness-qualified workspace runner must be observed');
  }

  const ids = new Set([...historical.keys(), ...inventory.flatMap(item => item.priorRunnerId ? [item.priorRunnerId] : [])]);

  for (const id of ids) {
    assert(/^[a-f0-9]{12,64}$/.test(id), 'Exact owned runner ID required');
    assert(!containers.some(container => container.id === id || container.id.length === 12 && id.startsWith(container.id)),
      'Historical owned workspace compute remains');
  }

  for (const container of containers)
    for (const id of owned) {
      const prefix = `gaia-workspace-${id}`;

      assert(container.name !== prefix && !(container.name.startsWith(prefix + '-') && /^[1-9]\d*(?:-workload)?$/.test(container.name.slice(prefix.length + 1))),
        'An exact owned workspace container name remains, including an unobserved creation');
    }

  return { observedRunnerIds: historical.size, verifiedRunnerIds: ids.size };
}
