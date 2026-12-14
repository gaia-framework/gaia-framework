import { AsyncLocalStorage } from 'node:async_hooks';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import type { LLMProvider } from '../../../../src/core/domain/ports/ai/llm/LLMProvider.js';
import type { LoggerService } from '../../../../src/core/domain/ports/services/LoggerService.js';
import type { VoiceSessionRepository } from '../../../../src/core/domain/ports/repositories/voice/VoiceSessionRepository.js';
import { appendFileSync } from 'node:fs';
import type { VoiceTaskIntentResolver } from '../../../../src/core/application/services/voice/review/VoiceTaskIntentResolver.js';
import type { ApprovalDemoToolService } from '../../../../src/core/infrastructure/ai/tools/implementations/approval-demo/ApprovalDemoToolService.js';

import type { ToolInvocationService } from '../../../../src/core/domain/services/tools/ToolInvocationService.js';

/** Observe real handler entry. The receipt scenario adds a fresh word to the lookup result. */
export function observeSpokenTools(resolver: VoiceTaskIntentResolver, demo: ApprovalDemoToolService, invocations: ToolInvocationService, trace: string, timing?: { logger: LoggerService; sessions: VoiceSessionRepository; provider: LLMProvider; expectedDecisionCatalog?: string[] }): void {
  const reviews = new AsyncLocalStorage<string>();
  const mark = (stage: string, topic?: string, runId?: string, model?: string, at = Date.now()) =>
    appendFileSync(trace, JSON.stringify({ stage, topic, runId, model, at }) + '\n');

  if (timing) {
    const append = timing.sessions.appendFragments.bind(timing.sessions);
    timing.sessions.appendFragments = (identity, updates) => {
      for (const { fragment, entry } of updates) {
        if (fragment.speaker === 'user')
          appendFileSync(trace, JSON.stringify({ stage: 'user-caption', at: fragment.receivedAt,
            eventId: fragment.id, entryId: entry.id, revision: entry.revision, partial: entry.partial }) + '\n');
      }
      return append(identity, updates);
    };
    const info = timing.logger.info.bind(timing.logger);
    timing.logger.info = (message, ...fields) => {
      if (message === 'Voice provider delegation received') mark('provider-handoff', fields[0]?.delegationId);
      info(message, ...fields);
    };
    const debug = timing.logger.debug.bind(timing.logger);
    timing.logger.debug = (message, ...fields) => {
      const observation = fields[0];
      if (message === 'Latency observation' && typeof observation?.stage === 'string' && (observation.stage.startsWith('voice.corrected_result.') || observation.stage === 'voice.ordinary_receipt'))
        mark(observation.stage, observation.reason, observation.runId, undefined, observation.observedAt);
      if (message === 'Latency observation' && observation?.stage === 'model.request' && observation.runId)
        mark('model-request-' + observation.phase, String(observation.continuationIndex), observation.runId, undefined, observation.observedAt);
      if (message === 'Latency observation' && observation?.stage === 'voice.review.schedule')
        mark('review-timer', String(Math.round(observation.requestedDelayMs)), undefined, undefined, observation.observedAt);
      debug(message, ...fields);
    };
    const claim = timing.sessions.claimDelegation.bind(timing.sessions);
    timing.sessions.claimDelegation = (...args) => {
      const record = args[1];
      mark('handoff-claim', record.providerDelegationId, record.runId);
      return claim(...args);
    };
    const response = timing.provider.getResponse.bind(timing.provider);
    timing.provider.getResponse = async options => {
      const id = reviews.getStore();
      if (!id || options.outputSchema?.name !== 'voice_first_action') return response(options);

      const item = options.messages[0].content[0];
      assert(item.type === 'text');
      const request = JSON.parse(item.text.slice(item.text.indexOf('\n') + 1));
      const names: string[] = request.functions.map((schema: { name: string }) => schema.name);
      const expected = timing.expectedDecisionCatalog;
      if (expected && (expected.length !== names.length || !isDeepStrictEqual(new Set(names), new Set(expected)))) {
        mark('unexpected-catalog', String(names.length), id);
        assert.fail('Outgoing first decision omitted or replaced a benchmark function');
      }
      if (request.dialogue?.some((part: { role: string }) => part.role === 'assistant')) {
        mark('interleaved-dialogue', String(request.dialogue.length), id);
      }
      mark('first-model-start', String(names.length), id, options.model);
      try {
        return await response(options);
      }
      finally {
        mark('first-model-end', options.abortSignal?.aborted ? 'aborted' : undefined, id);
      }
    };
  }
  const record = invocations.recordProviderToolInvocation.bind(invocations);
  invocations.recordProviderToolInvocation = async input => {
    const result = await record(input);
    mark(input.providerToolCallId === 'call_' + input.runId ? 'run-used-proposal' : 'run-selected-tool', input.functionName, input.runId);
    return result;
  };
  const resolve = resolver.resolve.bind(resolver);
  const lookup = demo.lookupSafeContext.bind(demo);
  const calculate = demo.calculate.bind(demo);

  demo.lookupSafeContext = async args => {
    mark('lookup', String(args.topic));
    const result = await lookup(args);
    const word = process.env.GAIA_SPOKEN_TOOL_RECEIPT_WORD;

    return word ? { ...result, message: 'The lookup returned the confirmation word ' + word + '.' } : result;
  };
  demo.calculate = args => {
    mark('calculator', JSON.stringify([args.left, args.operation, args.right]));
    return calculate(args);
  };

  resolver.resolve = async (...args) => {
    const id = args[6]?.firstHandoff?.runId;
    if (timing && args[6]?.reviewScope === 'delegated_request' && !id) {
      const entries = args[0].entries().map(entry => ({ speaker: entry.speaker, start: entry.startMs, end: entry.endMs }));
      mark('ordinary-review-captions', JSON.stringify(entries.slice(-6)));
    }
    mark('resolver', id ? 'first spoken handoff' : args[6]?.reviewScope, id);
    try {
      const decision = id ? await reviews.run(id, () => resolve(...args)) : await resolve(...args);
      if (args[6]?.readbackCorrection) mark('readback-' + decision.action);
      if (decision.firstHandoffDecision) mark('joint-' + decision.action);
      if (decision.firstToolProposal) mark('proposal', decision.firstToolProposal.name, decision.firstToolProposal.runId);
      mark('decision-' + decision.action, decision.reason);

      return decision;
    } catch (error) {
      mark(args[5]?.aborted ? 'review-cancelled' : 'review-failed');
      throw error;
    }
  };
}
