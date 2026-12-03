import { responsesContextCodec } from '../../../src/core/infrastructure/ai/llm/context/codecs/PortableContextCodecs.js';
import type { ResponseInputItem } from 'openai/resources/responses/responses.js';
import assert from 'node:assert/strict';
import { appendFile } from 'node:fs/promises';
import type { RunExecutionSessionFactory, RunExecutionBinding } from '../../../src/core/domain/services/runs/RunExecutionSession.js';
import type { RunContextAdapter } from '../../../src/core/domain/ports/ai/llm/RunContextAdapter.js';

/** Observe the exact production adapter and input, before any compaction request. */
export function observeRunCompactionCalibration(factory: RunExecutionSessionFactory, evidencePath: string): void {
  const create = factory.create.bind(factory);

  factory.create = async input => {
    const session = await create(input);

    if (input.settings.context?.mode !== 'auto') return session;

    const prepare = session.prepareRequest.bind(session);
    let calibrated = false;

    session.prepareRequest = async <T>(binding: RunExecutionBinding, items: readonly T[], adapter?: RunContextAdapter<T>): Promise<T[]> => {
      if (!calibrated) {
        assert(binding.model === 'azure/gpt-6.1-sol' && adapter, 'Select the bounded Azure text adapter explicitly');
        const settings = input.settings.context!;
        const window = Math.min(settings.contextWindowTokens!, adapter.contextWindowTokens!);
        const usable = window - adapter.reservedOutputTokens;
        const trigger = Math.floor(usable * (settings.triggerRatio ?? 0.75));
        const target = Math.floor(usable * (settings.targetRatio ?? 0.5));
        const counted = await adapter.countTokens(items, input.signal);
        const partition = responsesContextCodec.partition(items as readonly ResponseInputItem[]);
        const retained = [...partition.pinned, ...partition.recent] as T[];
        const retainedCount = await adapter.countTokens(retained, input.signal);
        const preFramingSummaryHeadroom = target - retainedCount;
        const calibration = {
          runId: input.authority.runId,
          counted,
          window,
          modelWindow: adapter.contextWindowTokens,
          usable,
          trigger,
          target,
          retainedCount,
          preFramingSummaryHeadroom,
          reservedOutputTokens: adapter.reservedOutputTokens,
          model: binding.model,
          countedWithProductionAdapter: true
        };

        await appendFile(evidencePath, JSON.stringify(calibration) + '\n');
        assert(Number.isSafeInteger(counted) && counted >= trigger && counted <= usable,
          'Exact production adapter count must cross compaction trigger while fitting usable context');
        assert(preFramingSummaryHeadroom > 0, 'Retained input must leave space for a summary; the transport guard checks actual requested output');
        calibrated = true;
      }

      return prepare(binding, items, adapter);
    };

    return session;
  };
}
