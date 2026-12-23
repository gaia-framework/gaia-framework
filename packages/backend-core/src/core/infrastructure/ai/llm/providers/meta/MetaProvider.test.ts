import { expect } from 'chai';
import sinon from 'sinon';
import OpenAI from 'openai';
import { ConfigService } from '@gaia-framework/config';
import { WinstonLoggerService } from '../../../../services/logging/WinstonLoggerService.js';
import { DefaultToolExecutor } from '../../../tools/executors/DefaultToolExecutor.js';
import { ToolProcessor } from '../../../tools/processing/ToolProcessor.js';
import { OpenAIResponsesApiService } from '../openai/responses/OpenAIResponsesApiService.js';
import {
  META_BASE_URL,
  metaModelInfo,
  metaResponsesPolicy,
  validateMetaSettings,
} from './MetaConfig.js';
import { normalizeMetaError } from './MetaErrorPolicy.js';
import {
  validateMetaResponse,
  validateMetaStream,
} from './MetaResponseValidation.js';
import type { Responses } from 'openai/resources/responses/responses.js';
import { createRunExecutionSession } from '../../../../../domain/services/runs/RunExecutionSession.test.fixture.js';
import { MetaLLMProvider } from './MetaLLMProvider.js';
import { SubagentWaitSuspended } from '../../../../../domain/errors/SubagentWaitSuspended.js';
import { SubagentBudgetAdmissionSuspended } from '../../../../../domain/errors/SubagentBudgetAdmissionSuspended.js';
import { RunRecoveryRequiredError } from '../../../../../domain/errors/RunRecoveryRequiredError.js';
import { VoiceContextSuspended } from '../../../../../domain/errors/VoiceContextSuspended.js';
import type { LLMResponseOptions } from '../../../../../domain/ports/ai/llm/LLMProvider.js';

describe('Meta Responses policy', () => {
  afterEach(() => sinon.restore());

  it('binds portable Run checkpoints to the same Meta transport and upstream model as the request', async () => {
    const config = { getOptionalBoolean: () => true, getOptionalString: () => 'test-key' };
    const responses: OpenAIResponsesApiService = Object.create(OpenAIResponsesApiService.prototype);
    const provider = new MetaLLMProvider(config as unknown as ConfigService, responses, null!, null!, null!);
    const adapter = provider as unknown as {
      transformAndMapMessages(): Promise<unknown[]>;
      prepare(options: LLMResponseOptions): Promise<{ transport: { contextAdapter: { continuationIdentity?: string } } }>;
    };
    sinon.stub(adapter, 'transformAndMapMessages').resolves([]);
    const prepare = (model: string) => adapter.prepare({
      model, userId: 'user', messages: [], toolExecutionContext: { userId: 'user', executionSession: createRunExecutionSession('run') },
    } as LLMResponseOptions);

    const { transport } = await prepare('meta/muse-spark-1.3');
    const expected = responses.getContinuationIdentity('muse-spark-1.3', { baseURL: META_BASE_URL, apiKey: 'rotated-key' });
    expect(transport.contextAdapter.continuationIdentity).to.equal(expected);
    expect((await prepare('meta/muse-ember-1.0')).transport.contextAdapter.continuationIdentity).not.to.equal(expected);
  });

  for (const streamed of [false, true])
    for (const error of [new SubagentWaitSuspended(['child']), new VoiceContextSuspended('task', 'hold', 'Question'),
      new SubagentBudgetAdmissionSuspended('budget_exhausted'), new RunRecoveryRequiredError()])
      it(`preserves ${error.name} control flow in ${streamed ? 'streaming' : 'buffered'} execution`, async () => {
        async function* suspended() { yield* []; throw error; }
        const responses = { getResponseEvents: suspended } as unknown as OpenAIResponsesApiService;
        const streams = { getResponseStream: suspended } as unknown as import('../../../../services/chat/ResponsesApiStreamService.js').ResponsesApiStreamService;
        const provider = new MetaLLMProvider(null!, responses, streams, null!, null!);
        sinon.stub(provider as unknown as { prepare: () => Promise<unknown> }, 'prepare').resolves({ params: {}, transport: {} });
        let actual: unknown;
        try {
          const stream = streamed ? provider.getResponseStream({} as LLMResponseOptions) : provider.getResponseEvents({} as LLMResponseOptions);
          for await (const _ of stream) { /* No provider call is needed to validate control flow. */ }
        } catch (caught) { actual = caught; }
        expect(actual).to.equal(error);
        expect(provider.supportsBoundedSubagentExecution('meta/muse-wonder-1.0')).to.equal(true);
      });

  it('lists Standard Wonder and both Ember versions with Spark first', () => {
    expect(metaModelInfo.map((model) => model.id)).to.deep.equal([
      'meta/muse-spark-1.3',
      'meta/muse-wonder-1.0',
      'meta/muse-ember-1.1',
      'meta/muse-ember-1.0',
    ]);

    const { id, providerModel, displayName, ...capabilities } =
      metaModelInfo[0];

    expect({ id, providerModel, displayName }).to.deep.equal({
      id: 'meta/muse-spark-1.3',
      providerModel: 'muse-spark-1.3',
      displayName: 'Muse Spark 1.3',
    });
    expect(capabilities).to.deep.equal({
      provider: 'Meta',
      type: 'llm',
      supportsTools: true,
      supportsInstructions: true,
      supportsReasoning: true,
      supportedReasoningEfforts: [
        'minimal',
        'low',
        'medium',
        'high',
        'xhigh',
        'max',
      ],
      inputModalities: ['text', 'image'],
      outputModalities: ['text'],
      maxContextLength: 1_048_576,
    });

    expect(metaModelInfo[1]).to.deep.equal({
      ...capabilities,
      id: 'meta/muse-wonder-1.0',
      providerModel: 'muse-wonder-1.0',
      displayName: 'Muse Wonder 1.0',
    });
    for (const [index, version] of ['1.1', '1.0'].entries()) {
      const providerModel = `muse-ember-${version}`;
      const model = `meta/${providerModel}`;

      expect(metaModelInfo[index + 2]).to.deep.equal({
        ...capabilities,
        id: model,
        providerModel,
        displayName: `Muse Ember ${version}`,
        maxOutputTokens: 524_288,
      });
      expect(() => validateMetaSettings(model, { maxTokens: 524_288 })).not.to.throw();
      expect(() => validateMetaSettings(model, { maxTokens: 524_289 })).to.throw('Meta output-token limit');
    }

    expect(() =>
      validateMetaSettings('meta/muse-spark-1.3', { maxTokens: 524_289 }),
    ).not.to.throw();

    for (const unsupported of [
      'meta/muse-spark-1.3-contributor',
      'meta/muse-wonder-1.0-contributor',
      'meta/muse-wonder-full',
      'meta/muse-ember-1.0-contributor',
      'meta/muse-ember-1.1-contributor',
      'meta/unknown',
    ]) {
      expect(() => validateMetaSettings(unsupported)).to.throw('Unknown Meta');
    }
  });

  for (const model of metaModelInfo) {
    describe(model.id, () => {
      it('validates reasoning and settings without coercion', () => {
        expect(() => validateMetaSettings(model.id)).not.to.throw();

        for (const effort of model.supportedReasoningEfforts!) {
          expect(() =>
            validateMetaSettings(model.id, { reasoningEffort: effort }),
          ).not.to.throw();
        }

        for (const [settings, message] of [
          [{ reasoningEffort: 'none' as const }, 'none is unsupported'],
          [{ temperature: 3 }, 'Invalid Meta sampling setting'],
          [{ maxTokens: 15 }, 'Meta output-token limit'],
          [{ presencePenalty: NaN }, 'Invalid Meta sampling setting'],
        ] as const) {
          expect(() => validateMetaSettings(model.id, settings)).to.throw(message);
        }
      });

      it('allowlists stateless settings and preserves opaque input ordering', () => {
        const input = [
          {
            type: 'reasoning' as const,
            id: 'reasoning-id',
            summary: [],
            encrypted_content: 'PRIVATE',
          },
          {
            type: 'message' as const,
            role: 'assistant' as const,
            content: 'Working',
            phase: 'commentary' as const,
          },
          {
            type: 'function_call' as const,
            call_id: 'c1',
            name: 'lookup',
            arguments: '{}',
          },
          {
            type: 'function_call_output' as const,
            call_id: 'c1',
            output: '{}',
          },
        ];

        const result = metaResponsesPolicy({
          model: model.providerModel!,
          input,
          store: true,
          previous_response_id: 'old',
          background: true,
          truncation: 'auto',
          tools: [
            {
              type: 'function',
              name: 'mcp.lookup',
              parameters: { type: 'object' },
              strict: true,
            },
          ],
        });

        expect(result.model).to.equal(model.providerModel);
        expect(result.input).to.equal(input);
        expect(result.store).to.equal(false);
        expect(result.include).to.deep.equal(['reasoning.encrypted_content']);
        expect(result.reasoning).to.deep.equal({ summary: 'detailed' });
        expect(result.tools?.[0]).to.have.property('strict', false);

        for (const key of [
          'previous_response_id',
          'background',
          'truncation',
        ]) {
          expect(result).not.to.have.property(key);
        }

        expect(() =>
          metaResponsesPolicy({
            model: model.providerModel!,
            tools: [{ type: 'web_search' }],
          }),
        ).to.throw('Meta supports GAIA function tools');

        expect(() =>
          metaResponsesPolicy({
            model: model.providerModel!,
            tools: [
              {
                type: 'function',
                name: 'many.dots.here',
                parameters: { type: 'object' },
                strict: false,
              },
            ],
          }),
        ).to.throw('Meta supports GAIA function tools');
      });

      it('serializes both shared request modes with explicit credentials and detailed reasoning', async () => {
        const config = sinon.createStubInstance(ConfigService);
        config.getNumber.returns(3);

        const processor = sinon.createStubInstance(ToolProcessor);
        processor.toTools.returns([]);

        const requests: Array<Record<string, unknown>> = [];
        const fetchStub = sinon
          .stub(globalThis, 'fetch')
          .callsFake(async (url, init) => {
            expect(String(url)).to.equal('https://api.meta.ai/v1/responses');
            expect(new Headers(init?.headers).get('authorization')).to.equal(
              'Bearer meta-only',
            );

            const body = JSON.parse(String(init?.body)) as Record<
              string,
              unknown
            >;
            requests.push(body);

            const response = {
              id: 'r1',
              model: model.providerModel,
              status: 'completed',
              output: [],
              output_text: 'done',
            };

            return body.stream
              ? new Response(
                  'data: ' +
                    JSON.stringify({ type: 'response.completed', response }) +
                    '\n\n',
                  { headers: { 'content-type': 'text/event-stream' } },
                )
              : Response.json(response);
          });
        const service = new OpenAIResponsesApiService(
          sinon.createStubInstance(WinstonLoggerService),
          new OpenAI({ apiKey: 'never-use-openai' }),
          sinon.createStubInstance(DefaultToolExecutor),
          processor,
          config,
          {
            defaultSystemMessage: 'Test',
            memoryMessagePrefix: 'Memory',
            conversationRecapInstructions: 'Recap',
          },
        );
        const params = {
          model: model.id,
          userId: 'test',
          messages: [{ role: 'user' as const, content: 'Hi' }],
          settings: {
            reasoningEffort: 'max' as const,
            maxTokens: 1024,
            topP: 0.8,
          },
          outputFormat: 'json_object' as const,
        };
        const options = {
          apiKey: 'meta-only',
          baseURL: 'https://api.meta.ai/v1',
          requestPolicy: metaResponsesPolicy,
          validateResponse: (response: Responses.Response) =>
            validateMetaResponse(response, model.id),
          maxRetries: 0,
          logLevel: 'off' as const,
        };

        const debug = sinon.stub(console, 'debug');
        const info = sinon.stub(console, 'info');
        const previousLogLevel = process.env.OPENAI_LOG;
        process.env.OPENAI_LOG = 'debug';

        try {
          await service.getResponse(params, options, metaModelInfo);

          for await (const _ of await service.getResponseStream(
            params,
            options,
            metaModelInfo,
          )) {
            /* consume */
          }
        } finally {
          if (previousLogLevel === undefined) {
            delete process.env.OPENAI_LOG;
          } else {
            process.env.OPENAI_LOG = previousLogLevel;
          }
        }

        sinon.assert.notCalled(debug);
        sinon.assert.notCalled(info);
        expect(fetchStub.callCount).to.equal(2);

        for (const request of requests) {
          expect(request).to.include({
            model: model.providerModel,
            store: false,
            max_output_tokens: 1024,
            top_p: 0.8,
          });
          expect(request.reasoning).to.deep.equal({
            effort: 'max',
            summary: 'detailed',
          });
          expect(request.text).to.deep.equal({
            format: { type: 'json_object' },
          });
          expect(request.include).to.deep.equal([
            'reasoning.encrypted_content',
          ]);
        }
      });

      it('requires the selected upstream model and an explicit terminal response', async () => {
        expect(() =>
          validateMetaResponse(
            { model: model.providerModel!, status: 'completed' },
            model.id,
          ),
        ).not.to.throw();

        expect(() =>
          validateMetaResponse(
            { model: model.providerModel!, status: 'incomplete' },
            model.id,
          ),
        ).to.throw('before confirming');

        const wrongModel = metaModelInfo.find(
          (item) => item.id !== model.id,
        )!.providerModel!;

        expect(() =>
          validateMetaResponse(
            { model: wrongModel, status: 'completed' },
            model.id,
          ),
        ).to.throw('unexpected model');

        expect(() =>
          validateMetaResponse(
            { model: model.providerModel!, status: 'completed' },
            'meta/unknown',
          ),
        ).to.throw('unexpected model');

        for (const events of [
          [],
          [{ type: 'response.incomplete' }],
          [{ type: 'response.failed' }],
          [{ type: 'error' }],
          [
            {
              type: 'response.completed',
              response: { model: wrongModel, status: 'completed' },
            },
          ],
        ]) {
          let failure: unknown;

          try {
            for await (const _ of validateMetaStream(
              source(events),
              model.id,
            )) {
              /* consume */
            }
          } catch (error) {
            failure = error;
          }

          expect(failure).to.be.instanceOf(Error);
        }

        const events = [
          { type: 'response.output_text.delta', delta: 'hello' },
          {
            type: 'response.completed',
            response: { model: model.providerModel, status: 'completed' },
          },
        ];
        const received = [];

        for await (const event of validateMetaStream(
          source(events),
          model.id,
        )) {
          received.push(event);
        }

        expect(received).to.deep.equal(events);
      });
    });
  }

  it('sanitizes access, quota, timeout and cancellation without retaining raw causes', () => {
    for (const [status, code] of [
      [401, 'provider_authentication_failed'],
      [403, 'provider_access_denied'],
      [404, 'provider_model_unavailable'],
      [429, 'provider_rate_limited'],
      [422, 'provider_request_rejected'],
      [503, 'provider_unavailable'],
    ] as const) {
      const result = normalizeMetaError(
        Object.assign(new Error('PRIVATE SECRET INPUT'), { status }),
      );

      expect(result.code).to.equal(code);
      expect(result.message).not.to.include('PRIVATE');
      expect(result.cause).to.be.undefined;
    }

    expect(
      normalizeMetaError(new DOMException('PRIVATE', 'AbortError')).code,
    ).to.equal('operation_cancelled');
    expect(
      normalizeMetaError(new DOMException('PRIVATE', 'TimeoutError')).code,
    ).to.equal('provider_timeout');
  });
});

async function* source(events: unknown[]) {
  for (const event of events) {
    yield event as Responses.ResponseStreamEvent;
  }
}
