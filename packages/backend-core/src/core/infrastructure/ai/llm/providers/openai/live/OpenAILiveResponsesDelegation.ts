import type { ClientEvent, SessionConfig } from 'openai/resources/live/live';
import { z } from 'zod';
import type { VoiceResponsesPlan, VoiceResponsesBackend } from '../../../../../../domain/ports/speech/VoiceProvider.js';

const envelope = z.object({ delegation_id: z.string().min(1).nullish(), event: z.looseObject({ type: z.string() }) });
const response = z.object({ id: z.string().min(1), status: z.string().optional() });
const call = z.object({
  type: z.literal('function_call'), status: z.literal('completed').optional(),
  name: z.string().min(1), call_id: z.string().min(1), arguments: z.string().max(262144)
});
type Pending = z.infer<typeof call>;

const voiceTaskGuidance = 'When a function output has status handled_by_gaia, GAIA has resolved the caller’s current request and sent its answer directly to Live.'
  + ' A later correction may supersede the original tool arguments. Finish that delegation silently without another lookup or spoken summary.'
  + ' The next user request starts new work.';

const proposalGuidance = 'For a clear, explicit tool request, propose the matching function immediately, including when its execution requires approval.'
  + ' The proposal only submits the request to GAIA. GAIA will ask for any required approval before execution.'
  + ' Do not ask for approval yourself, report a result, or imply execution before GAIA returns the appropriate status.'
  + ' If required inputs are missing or the user is uncertain, clarify first.';

/** One owner per provider session. The backend gateway owns durable authorization and effects. */
export class OpenAILiveResponsesDelegation {
  private readonly abort = new AbortController();
  private readonly active = new Map<string, { id: string; calls: Pending[] }>();
  private readonly finished = new Set<string>();
  private readonly calls = new Set<string>();
  private readonly handoffs = new Map<string, number>();
  private readonly pendingDecisions = new Set<string>();
  private readonly voiceOwned = new Set<string>();
  private readonly forwarded = new Set<string>();
  private readonly deliveredResults = new Set<string>();
  private readonly nativeResults = new Map<string, (content?: string, terminal?: boolean) => void>();
  private resolving = false;
  private readonly allowed: Set<string>;

  constructor(private readonly backend: VoiceResponsesBackend, private readonly send: (command: ClientEvent) => void,
    private readonly fail: () => void,
    private readonly voiceTask?: (id: string, offsetMs: number) => void,
    private readonly onPending?: (active: boolean) => void) {
    this.allowed = new Set(backend.functions.map(tool => tool.name));
    for (const name of backend.voiceTaskFunctions ?? []) {
      if (!this.allowed.has(name) || !voiceTask) throw new Error('Invalid native voice task function');
      this.voiceOwned.add(name);
    }
    if (!backend.model.trim() || this.allowed.size !== backend.functions.length) throw new Error('Invalid Live Responses configuration');
  }

  static forPlan(plan: VoiceResponsesPlan): VoiceResponsesBackend {
    return { ...plan, reasoningEffort: 'low', voiceTaskFunctions: plan.functions.map(fn => fn.name),
      resolveCall: () => Promise.reject(new Error('Unowned hosted function')) };
  }

  config(includeInputAudio = false): SessionConfig.Responses {
    let instructions = this.backend.instructions;
    if (this.voiceOwned.size) {
      instructions += '\n' + voiceTaskGuidance;
      if (this.voiceOwned.size === this.allowed.size) instructions += '\n' + proposalGuidance;
    }

    return { type: 'responses', responses: {
      model: this.backend.model, instructions, parallel_tool_calls: false,
      ...(includeInputAudio && this.backend.model === 'gpt-6.3-astra' && { include_input_audio: true }),
      ...(this.backend.reasoningEffort && { reasoning: { effort: this.backend.reasoningEffort } }),
      tools: this.backend.functions.map(tool => ({ type: 'function', name: tool.name, description: tool.description,
        parameters: tool.parameters ? { ...tool.parameters } : { type: 'object', properties: {} }, strict: false }))
    } };
  }

  close(): void {
    this.abort.abort();
    for (const settle of this.nativeResults.values()) settle();
    this.active.clear();
    this.handoffs.clear();
    if (this.pendingDecisions.size) {
      this.pendingDecisions.clear();
      this.onPending?.(false);
    }
  }

  private beginHandoff(id: string, offsetMs: number): void {
    if (this.handoffs.has(id) || this.abort.signal.aborted) return;
    this.handoffs.set(id, offsetMs);

    // Only a follow-up can compete with GAIA's previous-answer correction review.
    // The initial request still needs the missing-handoff reminder.
    if (!this.forwarded.size) return;
    this.pendingDecisions.add(id);
    if (this.pendingDecisions.size === 1) this.onPending?.(true);
  }

  /** Returns true for hosted events, so the client-delegation coordinator never receives the same handoff. */
  handle(value: unknown): boolean {
    if (!value || typeof value !== 'object' || !('type' in value)) return false;
    if (value.type === 'error' && 'error' in value) {
      const error = z.object({ code: z.string(), client_event_id: z.string().nullish() }).safeParse(value.error);
      if (error.success && (error.data.code === 'responses_validation_failed'
        || error.data.client_event_id?.startsWith('gaia-responses-'))) {
        this.stop();
        return true;
      }
    }
    if (value.type === 'session.delegation.created') {
      const handoff = z.object({ delegation: z.object({ id: z.string().min(1) }), offset_ms: z.number().nonnegative() }).safeParse(value);
      if (!handoff.success || this.handoffs.size >= 4096) this.stop();
      else this.beginHandoff(handoff.data.delegation.id, handoff.data.offset_ms);
      return true;
    }
    if (value.type !== 'response.event') return false;
    if (this.abort.signal.aborted) return true;

    try {
      const { delegation_id: delegationId, event } = envelope.parse(value);
      if (!delegationId) {
        if (event.type === 'response.output_item.done' && (event.item as { type?: string } | undefined)?.type === 'function_call')
          throw new Error('Unattributed tool call');
        return true;
      }

      if (event.type === 'response.created') {
        const { id } = response.parse(event.response);
        if (this.finished.has(id)) return true;

        const previous = this.active.get(delegationId);
        if (previous && previous.id !== id) throw new Error('Overlapping Responses rounds');
        if (!previous) this.active.set(delegationId, { id, calls: [] });
      } else if (event.type === 'response.output_item.done' && (event.item as { type?: string } | undefined)?.type === 'function_call') {
        const pending = call.parse(event.item);
        const round = this.active.get(delegationId);
        if (!round) throw new Error('Unbound function call');

        const previous = round.calls.find(item => item.call_id === pending.call_id);
        if (previous && (previous.name !== pending.name || previous.arguments !== pending.arguments)) throw new Error('Conflicting call');
        if (!previous) round.calls.push(pending);
      } else if (['response.completed', 'response.failed', 'response.cancelled', 'response.incomplete'].includes(event.type)) {
        const result = response.parse(event.response);
        if (this.finished.has(result.id)) return true;

        const round = this.active.get(delegationId);
        if (round?.id !== result.id) throw new Error('Unbound response');
        this.active.delete(delegationId);
        this.finished.add(result.id);
        if (this.finished.size > 4096) throw new Error('Live session round limit exceeded');
        if (event.type === 'response.completed' && result.status === 'completed' && round.calls.length) {
          if (round.calls.length !== 1) throw new Error('Expected a sequential tool call');
          void this.complete(delegationId, result.id, round.calls[0]).catch(() => this.stop());
        }
        if (this.pendingDecisions.delete(delegationId) && !this.pendingDecisions.size) this.onPending?.(false);
      }
    } catch { this.stop(); }

    return true;
  }

  private stop(): void {
    if (this.abort.signal.aborted) return;
    this.close();
    this.fail();
  }

  /** Close the matching hosted function without sending a second question to the caller. */
  consumeReviewedCall(delegationId: string | null, commandId: string): boolean {
    if (!delegationId?.startsWith('responses:') || !commandId.startsWith('task-consumed:'))
      return false;

    // A replay or late review has no remaining waiter. Keep it out of the next spoken turn.
    this.nativeResults.get(delegationId)?.('GAIA already reviewed this input. No further action is required.', true);
    return true;
  }

  /** Mirror GAIA's exact correlated commentary into the outstanding hosted function result. */
  observeCommentary(delegationId: string | null, content: string, commandId: string): void {
    if (this.abort.signal.aborted || !this.forwarded.size || this.deliveredResults.has(commandId)) return;

    const pending = delegationId ? this.nativeResults.get(delegationId) : undefined;
    const result = commandId.startsWith('result:');
    // GAIA already asked the caller for more information. Their answer starts a fresh handoff.
    const directReply = commandId.startsWith('decision:') || commandId.startsWith('intake-clarification:');
    if (!result && !(pending && (directReply || commandId.startsWith('approval:')))) return;

    // A native continuation can commit a newer revision after the hosted function has
    // already received its one allowed output. Keep that revision available to the next
    // hosted turn without starting a second round or issuing another tool call.
    if (!pending && delegationId && (!delegationId.startsWith('responses:')
      || !this.forwarded.has(delegationId.slice('responses:'.length)))) return;
    if (!pending && this.nativeResults.size) return;
    if (this.deliveredResults.size >= 4096) {
      this.stop();
      return;
    }
    this.deliveredResults.add(commandId);
    if (pending) {
      pending(content, result || directReply);
    } else {
      this.send({ type: 'response.item.create', event_id: 'gaia-responses-context-' + this.deliveredResults.size,
        item: { type: 'message', role: 'assistant', content: JSON.stringify({ source: 'gaia_voice_task', result: content }) } });
    }
  }

  private nativeResult(delegationId: string): Promise<string> {
    const id = 'responses:' + delegationId;
    const offset = this.handoffs.get(delegationId);
    if (offset === undefined || !this.voiceTask) throw new Error('Missing voice handoff');
    if (this.forwarded.has(delegationId)) return Promise.resolve(JSON.stringify({
      executed: false, reason: 'GAIA owns this voice task. This additional function did not run.',
      instruction: 'Use the latest task update. A request for clarification does not confirm an action.'
    }));
    this.forwarded.add(delegationId);
    const handoff = this.voiceTask;

    return new Promise((resolve, reject) => {
      const settle = (content?: string, terminal = false) => {
        clearTimeout(timer);
        this.nativeResults.delete(id);
        resolve(JSON.stringify(content ? {
          source: 'gaia_voice_task', ...(terminal && { status: 'handled_by_gaia' }), result: content
        } : { status: 'outcome_unavailable' }));
      };
      const timer = setTimeout(settle, 30_000);
      this.nativeResults.set(id, settle);
      try {
        handoff(id, offset);
      } catch (error) {
        clearTimeout(timer);
        this.nativeResults.delete(id);
        reject(error);
      }
    });
  }

  private async complete(delegationId: string, responseId: string, item: Pending): Promise<void> {
    if (this.resolving || this.calls.has(item.call_id) || !this.allowed.has(item.name)) throw new Error('Unexpected function call');
    this.resolving = true;
    this.calls.add(item.call_id);
    const args = z.record(z.string(), z.unknown()).parse(JSON.parse(item.arguments));
    let handedOff = false;
    let output: string;
    if (this.voiceOwned.has(item.name) || this.forwarded.has(delegationId)) {
      output = await this.nativeResult(delegationId);
    } else output = await this.backend.resolveCall({ delegationId, responseId, callId: item.call_id,
      name: item.name, arguments: args }, this.abort.signal, () => {
        this.abort.signal.throwIfAborted();
        if (handedOff) return;

        const offset = this.handoffs.get(delegationId);
        if (offset === undefined || !this.voiceTask) throw new Error('Missing voice handoff');
        // Local task context uses null on the OpenAI wire. A hosted ID is not a client delegation.
        handedOff = true;
        this.voiceTask('gaia-hosted:' + item.call_id, offset);
      });
    this.resolving = false;
    if (this.abort.signal.aborted) return;
    this.send({ type: 'response.item.create', event_id: 'gaia-responses-output-' + this.calls.size, item: { type: 'function_call_output', call_id: item.call_id, output } });
    this.send({ type: 'response.create', event_id: 'gaia-responses-resume-' + this.calls.size });
  }
}
