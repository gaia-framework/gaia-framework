import assert from 'node:assert/strict';
import { z } from 'zod';
import type { LLMProviderFactoryRegistration } from '../../../../src/core/domain/ports/ai/llm/LLMProviderFactory.js';
import type { RunApprovalJsonValue } from '../../../../src/core/domain/models/runs/RunApproval.js';

export const hostedCartModel = 'hosted-cart/proposal';
const call = z.object({
  callId: z.string().min(1), name: z.enum(['read_taco_cart', 'edit_taco_cart', 'checkout_taco_order', 'approval_required_calculator', 'get_current_weather']),
  arguments: z.record(z.string(), z.json())
});

/** Fixture provider. The Live model already planned this call. GAIA admits and executes it once. */
export const hostedCartRun: LLMProviderFactoryRegistration<string> = {
  id: 'hosted-cart',
  toolApprovals: { continuationCodec: { version: 1, encode: id => [id], decode: values => z.string().parse(values[0]) } },
  create: ({ toolCalls }) => ({
    id: 'hosted-cart',
    supportsDurableToolApprovals: () => true,
    getModels: () => Promise.resolve([{ id: hostedCartModel, provider: 'hosted-cart', providerModel: 'proposal',
      displayName: 'Hosted cart test', type: 'llm', supportsTools: true, maxContextLength: 32768 }]),
    isValidModel: id => Promise.resolve(id === hostedCartModel),
    getResponse: () => Promise.reject(new Error('Use the Run event stream')),
    async *getResponseEvents(options) {
      const context = options.toolExecutionContext;
      assert(options.runId && context?.executionSession);
      const selection = { model: options.model, context, selectedTools: options.tools ?? [], abortSignal: options.abortSignal };
      const checkpoint = options.approvalResumeCheckpoint;
      const message = options.messages.at(-1)?.content.find(item => item.type === 'text');
      assert(message?.type === 'text' || checkpoint);
      const propose = async () => {
        assert(message?.type === 'text' && context.executionSession && options.runId);
        const [prepared] = await context.executionSession.prepareRequest(
          { provider: 'external:hosted-cart', model: options.model, codecVersion: 1 }, [message.text]);
        const proposal = call.parse(JSON.parse(z.string().parse(prepared)));
        context.executionSession.toolRoundBudget.consume();

        return toolCalls.execute({ ...selection, runId: options.runId, userId: options.userId, baseMessageCount: 0,
          calls: [{ providerCallId: proposal.callId, toolName: proposal.name, arguments: proposal.arguments as RunApprovalJsonValue }],
          continuation: proposal.callId });
      };
      const events = checkpoint ? toolCalls.resume({ ...selection, checkpoint }) : await propose();
      for await (const event of events) {
        if (event.kind === 'approval_required') {
          yield event.event;
          return;
        }
        if (event.kind === 'tool_invocation') {
          yield { type: 'message.tool_invocation.updated', event: 'message.tool_invocation.updated', toolInvocation: event.toolInvocation };
        } else {
          assert.equal(event.outcomes.length, 1);
          yield { type: 'message.completed', event: 'message.completed', message: { role: 'assistant',
            content: [{ type: 'text', text: JSON.stringify(event.outcomes[0]) }] } };
        }
      }
    }
  })
};
