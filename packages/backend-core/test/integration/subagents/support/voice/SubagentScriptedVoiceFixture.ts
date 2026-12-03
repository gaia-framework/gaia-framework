import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import type { LLMProviderRegistry } from '../../../../../src/core/domain/ports/ai/llm/LLMProviderRegistry.js';
import type { VoiceProvider, VoiceProviderEvent } from '../../../../../src/core/domain/ports/speech/VoiceProvider.js';
import type { RunAppService } from '../../../../../src/core/application/services/runs/RunAppService.js';
import type { ApprovalDemoToolService } from '../../../../../src/core/infrastructure/ai/tools/implementations/approval-demo/ApprovalDemoToolService.js';

type Json = Record<string, unknown>;
type DecisionAction = 'approve' | 'reject';
export type ScriptedVoiceCommand =
  | { operation: 'reply'; input: string; proposal: Json }
  | { operation: 'offerAcknowledgments'; enabled: boolean }
  | { operation: 'acknowledge'; commandId: string }
  | { operation: 'decisionFault'; runId: string; action: DecisionAction; phase: 'before' | 'after' }
  | { operation: 'snapshot'; sessionId?: string };

export interface ScriptedVoiceSnapshot {
  contexts: Array<{ sessionId: string; epoch: number; commandId: string; content: string; acknowledged: boolean }>;
  intents: Array<{ input: string; payload: Json; proposal: Json }>;
  submissions: Array<{ runId: string; requestId: string; action: DecisionAction; committed: boolean; fault?: 'before' | 'after' }>;
  connections: Array<{ sessionId: string; epoch: number; closed: boolean }>;
  calculatorExecutions: Array<{ arguments: unknown; result: unknown }>;
  session?: Json;
  delegations?: Json[];
}

/** Only installed by the credential-free disposable fixture. Persistence and Run authority stay real. */
export async function installSubagentScriptedVoiceFixture(services: {
  provider: VoiceProvider; providers: LLMProviderRegistry; runs: RunAppService; database: Knex;
  calculator: Pick<ApprovalDemoToolService, 'calculate'>;
}): Promise<(command: ScriptedVoiceCommand) => Promise<ScriptedVoiceSnapshot>> {
  assert.equal(process.env.GAIA_SUBAGENT_SCRIPTED_VOICE, 'true');
  assert.equal(process.env.GAIA_SUBAGENT_LIVE_PROVIDER, undefined);
  const state: ScriptedVoiceSnapshot = { contexts: [], intents: [], submissions: [], connections: [], calculatorExecutions: [] };
  const calculate = services.calculator.calculate.bind(services.calculator);

  services.calculator.calculate = async args => {
    const result = await calculate(args);

    state.calculatorExecutions.push({ arguments: structuredClone(args), result: structuredClone(result) });

    return result;
  };
  const replies = new Map<string, Json>();
  const acknowledgments = new Map<string, () => void>();
  let acknowledgeOffers = true;
  let fault: { runId: string; action: DecisionAction; phase: 'before' | 'after' } | undefined;
  const originalModel = services.provider.model.bind(services.provider);

  services.provider.model = () => {
    const model = originalModel();

    return {
      ...model,
      availability: { ...model.availability, configured: true },
      capabilities: { ...model.capabilities, alignedAssistantRecording: false }
    };
  };
  services.provider.connect = (input, receive) => {
    assert(input.session, 'The real session service must supply persisted admission identity');
    const identity = { sessionId: input.session.sessionId, epoch: input.session.epoch, closed: false };

    state.connections.push(identity);
    const emit = (event: VoiceProviderEvent) => {
      if (!identity.closed) receive(event);
    };

    setImmediate(() => emit({
      type: 'ready',
      providerSessionId: `scripted-${randomUUID()}`,
      model: input.model,
      voice: input.voice,
      sampleRate: 24000
    }));

    return {
      appendAudio() { },
      appendContext(kind, content, _delegationId, commandId) {
        const context = { sessionId: identity.sessionId, epoch: identity.epoch, commandId, content, acknowledged: false };

        state.contexts.push(context);
        const acknowledge = () => {
          if (identity.closed || context.acknowledged) return;

          context.acknowledged = true;
          emit({ type: 'ack', commandId, commandType: kind });
        };

        acknowledgments.set(commandId, acknowledge);

        if (acknowledgeOffers || !(commandId.startsWith('approval:') || commandId.startsWith('approval-child:')))
          setImmediate(acknowledge);
      },
      setMicrophoneMuted(_muted, commandId) {
        setImmediate(() => emit({ type: 'ack', commandId, commandType: 'microphone' }));
      },
      async close() {
        emit({ type: 'usage', seconds: 0, final: true });
        identity.closed = true;
      }
    };
  };

  const provider = await services.providers.getLlmProviderForModel('subagent-fixture/approval');
  const ordinaryResponse = provider.getResponse.bind(provider);

  provider.getResponse = async options => {
    if (options.runId || options.toolExecutionContext?.executionSession) return ordinaryResponse(options);

    assert.equal(options.outputFormat, 'json_object', 'Only the real semantic-intent model port is scripted');
    const text = options.messages.flatMap(message => message.content.flatMap(item => item.type === 'text' ? [item.text] : [])).join('');
    const payload = JSON.parse(text) as Json;
    const coordination = payload.coordination as Json;

    assert(coordination && typeof coordination.evidenceId === 'string');
    const input = payload.currentInput;
    assert(typeof input === 'string', 'Expected scripted voice input to be text');
    const scripted = replies.get(input);

    assert(scripted, `No scripted intent for this synthetic fixture input: ${input.slice(0, 120)}`);
    const proposal = {
      interpretation: 'conversation',
      evidenceId: coordination.evidenceId,
      supportingEvidenceIds: [coordination.evidenceId],
      consumedText: input,
      ...scripted
    };

    state.intents.push({ input, payload, proposal });

    return { id: randomUUID(), role: 'assistant', content: [{ type: 'text', text: JSON.stringify(proposal) }] };
  };

  for (const action of ['approve', 'reject'] as const) {
    const method = action === 'approve' ? 'approveRunApproval' : 'rejectRunApproval';
    const decide = services.runs[method].bind(services.runs);

    services.runs[method] = async (runId, requestId, userId, audit) => {
      assert(audit, 'Voice decisions must retain their real canonical audit');
      assert.equal(audit.source, 'realtime', 'This composition must decide through voice authority');
      assert.equal(audit.clientClass, 'gpt-live-voice');
      const armed = fault?.runId === runId && fault.action === action ? fault : undefined;

      if (armed) fault = undefined;

      const submission = { runId, requestId, action, committed: false, ...(armed ? { fault: armed.phase } : {}) };

      state.submissions.push(submission);

      if (armed?.phase === 'before') throw new Error('Synthetic internal decision result unavailable before commit');

      await decide(runId, requestId, userId, audit);
      submission.committed = true;

      if (armed?.phase === 'after') throw new Error('Synthetic internal decision result lost after commit');
    };
  }

  return async command => {
    if (command.operation === 'reply') {
      assert(command.input.length > 0 && command.input.length <= 6000);
      replies.set(command.input, structuredClone(command.proposal));
    } else if (command.operation === 'offerAcknowledgments') acknowledgeOffers = command.enabled;
    else if (command.operation === 'acknowledge') {
      const acknowledge = acknowledgments.get(command.commandId);

      assert(acknowledge, 'Only an actual provider context command may be acknowledged');
      acknowledge();
    } else if (command.operation === 'decisionFault') {
      assert(!fault, 'Only one explicitly armed internal fault is permitted');
      fault = { runId: command.runId, action: command.action, phase: command.phase };
    }

    const snapshot = structuredClone(state);

    if (command.operation === 'snapshot' && command.sessionId) {
      const session = await services.database('voice_sessions').where({ sessionId: command.sessionId }).first('state');

      snapshot.session = session ? decode(session.state) : undefined;
      snapshot.delegations = (await services.database('voice_delegations').where({ sessionId: command.sessionId }).select('delegation'))
        .map(row => decode(row.delegation));
    }

    return snapshot;
  };
}

function decode(value: unknown): Json {
  return typeof value === 'string' ? JSON.parse(value) as Json : value as Json;
}
