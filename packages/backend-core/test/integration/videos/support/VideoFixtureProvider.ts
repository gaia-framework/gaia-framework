import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type { LLMResponseOptions } from '../../../../src/core/domain/ports/ai/llm/LLMProvider.js';
import type { LLMProviderFactoryRegistration } from '../../../../src/core/domain/ports/ai/llm/LLMProviderFactory.js';
import type { MessageContentInput, ToolInvocationContentItem } from '../../../../src/core/domain/models/messages/Message.js';
import type { ApprovalAwareToolCallCoordinator } from '../../../../src/core/domain/services/runs/ApprovalAwareToolCallCoordinator.js';
import type { GenerateVideoParams } from '../../../../src/core/domain/ports/ai/videos/VideoGenerationProvider.js';

const { LLMResponseIncompleteError }: typeof import('../../../../src/core/domain/errors/LLMResponseIncompleteError.js') =
  await import(new URL('../../../../build/src/core/domain/errors/LLMResponseIncompleteError.js', import.meta.url).href);
const { OmniVideoAdapter }: typeof import('../../../../src/core/infrastructure/ai/videos/google/omni/OmniVideoAdapter.js') =
  await import(new URL('../../../../build/src/core/infrastructure/ai/videos/google/omni/OmniVideoAdapter.js', import.meta.url).href);
const { VideoGenerationFailure, inlineReferenceBytes }: typeof import('../../../../src/core/domain/models/videos/VideoGenerationRequest.js') =
  await import(new URL('../../../../build/src/core/domain/models/videos/VideoGenerationRequest.js', import.meta.url).href);

export function syntheticVideoProvider(filePath: string) {
  let active = 0;
  let peak = 0;
  let calls = 0;
  const users = new Set<string>();
  let lastReferences: { role: string; sha256: string }[] | undefined;
  const adapter = new OmniVideoAdapter(async (_connection, params, signal) => {
    calls++;
    active++;
    peak = Math.max(peak, active);
    users.add(params.userId!);
    lastReferences = (params.references ?? []).map(reference => ({
      role: reference.role,
      sha256: createHash('sha256').update(inlineReferenceBytes(reference)).digest('hex'),
    }));

    try {
      await delay(500, undefined, { signal });

      return await readFile(filePath);
    } finally {
      active--;
    }
  });

  return {
    generateVideo: (params: GenerateVideoParams) => {
      if (params.model !== 'google/gemini-omni-1.1-flash') {
        throw new VideoGenerationFailure('integration_fixture_only', 400, 'Synthetic video fixture only.');
      }

      return adapter.generate({ kind: 'developer', apiKey: 'fixture-unused' }, params);
    },
    statistics: () => ({ active, peak, calls, userCount: users.size, ...(lastReferences && { lastReferences }) }),
  };
}

function toolEvents(toolCalls: ApprovalAwareToolCallCoordinator<unknown>, options: LLMResponseOptions) {
  assert(options.toolExecutionContext && options.runId);

  if (options.approvalResumeCheckpoint) {
    return toolCalls.resume({
      checkpoint: options.approvalResumeCheckpoint,
      model: options.model,
      selectedTools: options.tools ?? [],
      context: options.toolExecutionContext,
      abortSignal: options.abortSignal,
    });
  }

  const text = options.messages.at(-1)?.content?.find(item => item.type === 'text');

  assert(text && text.type === 'text');
  options.toolExecutionContext.executionSession!.toolRoundBudget.consume();

  return toolCalls.execute({
    runId: options.runId,
    userId: options.userId,
    model: options.model,
    baseMessageCount: options.messages.length,
    selectedTools: options.tools ?? [],
    calls: [{ providerCallId: randomUUID(), toolName: 'generate_video', arguments: JSON.parse(text.text) }],
    continuation: null,
    context: options.toolExecutionContext,
    abortSignal: options.abortSignal,
  });
}

async function prepareFixtureRequest(options: LLMResponseOptions, phase: 'initial' | 'continuation'): Promise<void> {
  const context = options.toolExecutionContext;
  const session = context?.executionSession;

  assert(context && session, 'Synthetic video chat requires the same checkpointed session as supported task providers');
  const request = { model: options.model, phase };
  const [prepared] = await session.prepareRequest(
    { provider: 'external:video-fixture', model: options.model, codecVersion: 1 }, [request], {
    contextWindowTokens: 32768,
    reservedOutputTokens: 2048,
    countTokens: async values => Math.ceil(JSON.stringify(values).length / 4),
    compact: async () => {
      throw new Error('Synthetic video fixture does not qualify compaction');
    },
  });

  assert.deepEqual(prepared, request, 'Protected fixture continuation must preserve its model and phase');
  // Scripted request accounting only; this fixture never contacts a model vendor.
  await context.onModelUsage?.({ inputTokens: 20, outputTokens: 5 });
}

export function videoFixtureLLM(filePath: string): LLMProviderFactoryRegistration {
  const models = ['video-fixture/seed', 'video-fixture/tool', 'video-fixture/video', 'video-fixture/failure'];

  return {
    id: 'video-fixture',
    toolApprovals: { continuationCodec: { version: 1, encode: () => [null], decode: () => null } },
    create: ({ toolCalls }) => ({
      id: 'video-fixture',
      getModels: async () => models.map(id => ({
        id,
        providerModel: id,
        displayName: id,
        provider: 'Fixture',
        type: 'llm',
        maxContextLength: 32768,
        maxOutputTokens: 2048,
      })),
      isValidModel: async model => models.includes(model),
      getResponse: async () => {
        throw new Error('Fixture requires streaming');
      },
      async *getResponseStream(options) {
        const content: MessageContentInput[] = [];

        if (!options.approvalResumeCheckpoint) await prepareFixtureRequest(options, 'initial');

        if (options.model === 'video-fixture/tool') {
          for await (const event of toolEvents(toolCalls, options)) {
            if (event.kind === 'approval_required') {
              yield event.event;

              return;
            }

            if (event.kind === 'tool_invocation') {
              const index = content.findIndex(item => item.type === 'tool_invocation'
                && item.toolInvocationId === event.toolInvocation.toolInvocationId);

              if (index >= 0) content[index] = event.toolInvocation;
              else content.push(event.toolInvocation);

              yield {
                type: 'message.tool_invocation.updated',
                event: 'message.tool_invocation.updated',
                toolInvocation: event.toolInvocation
              };
            }
          }

          await prepareFixtureRequest(options, 'continuation');
        } else if (options.model !== 'video-fixture/seed') {
          const bytes = await readFile(filePath);
          const item: ToolInvocationContentItem = {
            type: 'tool_invocation',
            toolInvocationId: randomUUID(),
            toolId: 'videoGeneration',
            functionName: 'generate_video',
            status: 'completed',
            displayResult: { value: { videos: [{ type: 'video', url: `data:video/mp4;base64,${bytes.toString('base64')}` }] } },
          };

          content.push(item);
          yield {
            type: 'message.tool_invocation.updated',
            event: 'message.tool_invocation.updated',
            toolInvocation: item
          };

          if (options.model === 'video-fixture/failure') {
            throw new LLMResponseIncompleteError('fixture_video_continuation_failure');
          }
        }

        content.push({ type: 'text', text: 'Synthetic video fixture result.' });
        yield {
          type: 'message.completed',
          event: 'message.completed',
          message: { role: 'assistant', content }
        };
      },
    }),
  };
}
