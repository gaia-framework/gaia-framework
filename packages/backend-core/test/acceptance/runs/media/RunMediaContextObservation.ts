import { appendFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { RunExecutionSessionFactory } from '../../../../src/core/domain/services/runs/RunExecutionSession.js';
import { createRunMediaContextCodec } from '../../../../src/core/infrastructure/ai/llm/context/codecs/RunMediaContextCodecs.js';
import type { SubagentRunCoordinator } from '../../../../src/core/domain/ports/services/runs/SubagentRunCoordinator.js';

export function observeMediaTransport(transport: typeof fetch, path: string): typeof fetch {
  return async (input, init) => {
    try {
      const response = await transport(input, init);

      if (!response.ok) {
        await appendFile(path, JSON.stringify({ status: response.status,
          response: await response.clone().text() }) + '\n');
      } else if (response.headers.get('content-type')?.includes('application/json')) {
        const body = await response.clone().json() as { status?: string; incomplete_details?: unknown; usage?: unknown };

        if (body.status) await appendFile(path, JSON.stringify({ status: response.status, completion: body.status,
          incomplete: body.incomplete_details, usage: body.usage }) + '\n');
      }

      return response;
    } catch (error) {
      await appendFile(path, JSON.stringify({ name: error instanceof Error ? error.name : 'unknown',
        assertion: error instanceof Error && error.name === 'AssertionError' ? error.message : undefined }) + '\n');

      throw error;
    }
  };
}

export function observeMediaUsage(coordinator: SubagentRunCoordinator, path: string,
  beforeReserve: (runId: string) => Promise<void> = async () => {}): void {
  const reserve = coordinator.reserveModelRequest.bind(coordinator);
  const settle = coordinator.settleModelRequest.bind(coordinator);

  coordinator.reserveModelRequest = async (...args) => {
    await beforeReserve(args[0]);

    const id = await reserve(...args);

    await appendFile(path, JSON.stringify({ event: 'reserved', id, runId: args[0], at: Date.now() }) + '\n');

    return id;
  };
  coordinator.settleModelRequest = async (...args) => {
    await settle(...args);

    if (args[3]?.inputTokens != null && args[3].outputTokens != null) {
      await appendFile(path, JSON.stringify({ event: 'settled', id: args[2], runId: args[0], at: Date.now(),
        inputTokens: args[3].inputTokens, outputTokens: args[3].outputTokens }) + '\n');
    }
  };
}

/** Align only the first child calls, before admission/usage timing. Real provider
 * requests and production execution remain unchanged after the gate opens. */
export function createMediaChildStartGate(rootForChild: (runId: string) => Promise<string | undefined>,
  timeoutMs = 120000): (runId: string) => Promise<void> {
  const roots = new Map<string, { children: Set<string>; ready: Promise<void>; release: () => void }>();

  return async runId => {
    const root = await rootForChild(runId);

    if (!root || root === runId) return;

    let gate = roots.get(root);

    if (!gate) {
      let release!: () => void;
      const ready = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Eight live child starts did not reach the qualification gate')), timeoutMs);

        release = () => { clearTimeout(timer); resolve(); };
      });

      gate = { children: new Set(), ready, release };
      roots.set(root, gate);
    }

    gate.children.add(runId);

    if (gate.children.size === 8) gate.release();

    await gate.ready;
  };
}

/** Read-only proof of actual prepared media; never records private credentials or image bytes. */
export function observeRunMediaContext(factory: RunExecutionSessionFactory, path: string): void {
  const create = factory.create.bind(factory);

  factory.create = async input => {
    const session = await create(input);
    const prepare = session.prepareRequest.bind(session);
    const retain = session.retainToolResults?.bind(session);
    let completedTools: Array<{ name: string; value: unknown }> = [];

    session.retainToolResults = results => {
      retain?.(results);
      completedTools.push(...results.map(result => ({ name: result.toolName, value: result.value })));
    };
    session.prepareRequest = async (binding, items, adapter) => {
      if (adapter && !observedCounters.has(adapter)) {
        observedCounters.add(adapter);

        const count = adapter.countTokens.bind(adapter);

        adapter.countTokens = async (window, signal) => {
          const value = await count(window, signal);

          await appendFile(`${path}.counts`, JSON.stringify({ event: 'counted', runId: input.authority.runId, count: value,
            window: input.settings.context?.contextWindowTokens, reservedOutput: adapter.reservedOutputTokens }) + '\n');

          return value;
        };
      }

      let prepared;

      try {
        prepared = await prepare(binding, items, adapter);
      } catch (error) {
        const reason = error && typeof error === 'object' && 'reason' in error ? String(error.reason) : undefined;

        await appendFile(path, JSON.stringify({ runId: input.authority.runId, event: 'preparation_failed',
          name: error instanceof Error ? error.name : 'unknown', reason }) + '\n');
        // Only this disposable synthetic fixture installs the observer. Retain
        // the exact failed input privately so failures can be reproduced offline.
        await writeFile(`${path}.${input.authority.runId}.failed-input.private.json`, JSON.stringify(items));

        throw error;
      }

      const parts = createRunMediaContextCodec('responses').inspect(prepared);

      await appendFile(path, JSON.stringify({ runId: input.authority.runId, at: new Date().toISOString(),
        media: parts.map(part => ({ hash: createHash('sha256').update(String(part.content.url)).digest('hex'), type: part.content.type })),
        nativeMediaRead: completedTools.some(tool => tool.name === 'run_media_read'),
        results: completedTools.map(tool => ({ name: tool.name, characters: JSON.stringify(tool.value).length })),
        providerFormat: binding.provider, items: prepared.length,
      }) + '\n');
      completedTools = [];

      return prepared;
    };

    return session;
  };
}

const observedCounters = new WeakSet<object>();
