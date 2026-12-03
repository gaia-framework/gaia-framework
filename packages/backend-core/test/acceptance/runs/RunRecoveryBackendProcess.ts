import { fork, type ChildProcess } from 'node:child_process';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { calls, resultReferences, workspaceResults } from './RunRecoveryFixture.ts';

export const completedBoundaries = new Set<string>();
export const retentionBoundaries = new Set<string>();
export const retentionInvocations: Array<{
  runId: string; toolName: string; providerCallId: string; checkpointId: string; arguments: unknown;
}> = [];

export async function startBackendProcess(
  restarted = false,
  worker = false,
  environment: Record<string, string> = {},
): Promise<{ pid: number; shutdown(): Promise<void>; crash(): Promise<void>; seedRetentionHistory(conversationId: string): Promise<number> }> {
  const child = fork(fileURLToPath(new URL('./RunRecoveryBackend.ts', import.meta.url)), [], {
    execPath: process.execPath,
    // Node 24 strips these fixture-only types; application code uses its compiled output.
    execArgv: [],
    env: {
      ...process.env,
      ...environment,
      GAIA_RUN_DURABLE_API_ACCEPTANCE: 'true',
      GAIA_FIXTURE_RESTARTED: String(restarted),
      GAIA_FIXTURE_WORKER: String(worker),
    },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    windowsHide: true,
  });

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Fixture backend startup timed out')), 120_000);

    child.once('exit', code => {
      clearTimeout(timeout);
      reject(new Error(`Fixture backend exited with ${code}`));
    });

    child.on('message', message => {
      if (!message || typeof message !== 'object' || !('kind' in message)) return;

      if (message.kind === 'ready') {
        clearTimeout(timeout);
        resolve();
      }

      if (message.kind === 'boundary' && 'runId' in message && typeof message.runId === 'string') {
        completedBoundaries.add(message.runId);
      }

      if (message.kind === 'retention-boundary' && 'runId' in message && typeof message.runId === 'string') {
        retentionBoundaries.add(message.runId);
      }

      if (message.kind === 'retention-tool' && 'runId' in message && typeof message.runId === 'string'
        && 'toolName' in message && typeof message.toolName === 'string'
        && 'providerCallId' in message && typeof message.providerCallId === 'string'
        && 'checkpointId' in message && typeof message.checkpointId === 'string' && 'arguments' in message) {
        retentionInvocations.push({ runId: message.runId, toolName: message.toolName,
          providerCallId: message.providerCallId, checkpointId: message.checkpointId, arguments: message.arguments });
      }

      if (message.kind === 'result-reference' && 'runId' in message && typeof message.runId === 'string'
        && 'checkpointId' in message && typeof message.checkpointId === 'string'
        && 'providerCallId' in message && typeof message.providerCallId === 'string') {
        resultReferences.set(message.runId, { checkpointId: message.checkpointId, providerCallId: message.providerCallId });
      }

      if (message.kind === 'tool' && 'runId' in message && typeof message.runId === 'string'
        && 'round' in message && typeof message.round === 'number') {
        calls.set(message.runId, [...(calls.get(message.runId) ?? []), message.round]);
      }

      if (message.kind === 'workspace-result' && 'runId' in message && typeof message.runId === 'string'
        && 'round' in message && typeof message.round === 'number'
        && 'toolName' in message && typeof message.toolName === 'string' && 'output' in message) {
        workspaceResults.set(message.runId, [...(workspaceResults.get(message.runId) ?? []), {
          round: message.round, toolName: message.toolName, output: message.output,
          resumed: 'resumed' in message && message.resumed === true,
        }]);
      }
    });
  }).catch(async error => {
    await stop(child, true);
    throw error;
  });

  return {
    pid: child.pid!,
    shutdown: () => stop(child, false),
    crash: () => stop(child, true),
    seedRetentionHistory: conversationId => seedRetentionHistory(child, conversationId),
  };
}

async function seedRetentionHistory(child: ChildProcess, conversationId: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error('Fixture history seeding timed out')), 120_000);
    const finish = (error?: Error, tokens?: number) => {
      clearTimeout(timeout);
      child.off('message', listener);
      if (error) reject(error);
      else resolve(tokens!);
    };
    const listener = (message: unknown) => {
      if (!message || typeof message !== 'object' || !('conversationId' in message) || message.conversationId !== conversationId || !('kind' in message)) return;
      if (message.kind === 'retention-history-seeded' && 'contextWindowTokens' in message && typeof message.contextWindowTokens === 'number') finish(undefined, message.contextWindowTokens);
      if (message.kind === 'retention-history-seed-failed') finish(new Error('Fixture history seeding failed'));
    };
    child.on('message', listener);
    child.send({ kind: 'seed-retention-history', conversationId });
  });
}

async function stop(child: ChildProcess, crash: boolean): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    if (!crash) assert.equal(child.exitCode, 0, 'Fixture shutdown must exit successfully');
    return;
  }

  const exited = once(child, 'exit');
  const timeout = setTimeout(() => child.kill('SIGKILL'), 20_000);

  try {
    if (crash) child.kill('SIGKILL');
    else child.send('shutdown');

    await exited;
    if (!crash) assert.equal(child.exitCode, 0, 'Fixture shutdown must exit successfully, without fallback SIGKILL');
  } finally {
    clearTimeout(timeout);
  }
}
