import assert from 'node:assert/strict';
import { appendFile } from 'node:fs/promises';
import type { ResponseInputItem } from 'openai/resources/responses/responses.js';
import type { RunExecutionSessionFactory, RunExecutionBinding } from '../../../src/core/domain/services/runs/RunExecutionSession.js';
import type { RunContextAdapter } from '../../../src/core/domain/ports/ai/llm/RunContextAdapter.js';
import type { RetainedRunToolResult } from '../../../src/core/domain/services/runs/RunToolResultContext.js';

/** Observe production projection without changing its inputs, counts or decisions. */
export function observeRunResultBudget(factory: RunExecutionSessionFactory, evidencePath: string): void {
  const create = factory.create.bind(factory);

  factory.create = async input => {
    const session = await create(input);
    const retain = session.retainToolResults?.bind(session);
    const prepare = session.prepareRequest.bind(session);
    const pending = new Map<string, RetainedRunToolResult>();
    const observedAdapters = new WeakSet<object>();
    assert(retain, 'The candidate must register canonical results');

    session.retainToolResults = results => {
      retain(results);
      for (const result of results) pending.set(result.reference.providerCallId, result);
    };

    session.prepareRequest = async <T>(binding: RunExecutionBinding, items: readonly T[], adapter?: RunContextAdapter<T>): Promise<T[]> => {
      if (adapter && !observedAdapters.has(adapter)) {
        observedAdapters.add(adapter);
        const compact = adapter.compact.bind(adapter);
        const count = adapter.countTokens.bind(adapter);
        let compactionCounts: number[] | undefined;
        adapter.countTokens = async (...args) => {
          const value = await count(...args);
          compactionCounts?.push(value);
          return value;
        };
        adapter.compact = async (...args) => {
          compactionCounts = [];
          try {
            return await compact(...args);
          } catch (error) {
            await appendFile(evidencePath, JSON.stringify({
              runId: input.authority.runId, stage: 'compaction', adapter: adapter.constructor.name,
              name: error instanceof Error ? error.name : 'unknown',
              compactionCounts,
              frames: error instanceof Error ? error.stack?.split('\n').slice(1, 7) : [],
            }) + '\n');
            throw error;
          } finally {
            compactionCounts = undefined;
          }
        };
      }
      let prepared: T[];
      try {
        prepared = await prepare(binding, items, adapter);
      } catch (error) {
        await appendFile(evidencePath, JSON.stringify({ runId: input.authority.runId, failed: true,
          reason: error && typeof error === 'object' && 'reason' in error ? error.reason : 'request_preparation_failed' }) + '\n');
        throw error;
      }
      if (!pending.size) return prepared;

      assert(binding.model === 'azure/gpt-6.1-sol' && adapter, 'Select the explicit production Azure adapter');
      const window = Math.min(input.settings.context?.contextWindowTokens ?? Infinity, adapter.contextWindowTokens ?? Infinity);
      const trigger = Math.floor((window - adapter.reservedOutputTokens) * (input.settings.context?.triggerRatio ?? 0.75));
      const counted = await adapter.countTokens(prepared, input.signal);
      const outputs = (prepared as readonly ResponseInputItem[]).flatMap(item =>
        item.type === 'function_call_output' && typeof item.output === 'string' ? [item] : []);
      const observations = [...pending.values()].flatMap(result => {
        const output = outputs.find(item => item.call_id === result.reference.providerCallId);
        if (!output) return [];
        const serialized = JSON.stringify(result.value);
        const delivered = JSON.parse(output.output as string);
        const page = result.toolName === 'run_tool_result_read' && delivered && typeof delivered === 'object'
          ? { offset: delivered.offset, nextOffset: delivered.nextOffset, totalCharacters: delivered.totalCharacters, hasMore: delivered.hasMore }
          : undefined;

        return [{ toolName: result.toolName, callId: result.reference.providerCallId,
          canonicalCharacters: serialized.length, canonicalCodePoints: [...serialized].length,
          deliveredCharacters: (output.output as string).length,
          complete: JSON.stringify(delivered) === serialized, truncated: delivered?.truncated === true, page }];
      });

      await appendFile(evidencePath, JSON.stringify({ runId: input.authority.runId, counted, trigger,
        window, reservedOutputTokens: adapter.reservedOutputTokens, results: observations }) + '\n');
      assert(Number.isSafeInteger(counted) && counted < trigger, 'Actual prepared request must retain context headroom');
      pending.clear();
      return prepared;
    };

    return session;
  };
}
