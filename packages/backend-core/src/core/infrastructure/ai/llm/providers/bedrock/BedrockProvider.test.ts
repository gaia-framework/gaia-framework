import 'reflect-metadata';
import assert from 'node:assert/strict';
import { BedrockRuntimeClient, ConverseCommand, type ConverseStreamOutput } from '@aws-sdk/client-bedrock-runtime';
import { ConfigService } from '@gaia-framework/config';
import sinon from 'sinon';
import { BedrockCatalog, catalogModels } from './BedrockCatalog.js';
import { bedrockMessages } from './BedrockMessages.js';
import { bedrockChunks, bedrockCompletion } from './BedrockOutput.js';
import { BedrockService } from './BedrockService.js';
import { ToolProcessor } from '../../../tools/processing/ToolProcessor.js';

const opus = {
  modelId: 'anthropic.claude-opus-5-5',
  modelName: 'Claude Opus 5.5',
  providerName: 'Anthropic',
  inputModalities: ['TEXT'],
  outputModalities: ['TEXT'],
  inferenceTypesSupported: ['INFERENCE_PROFILE'],
  modelLifecycle: { status: 'ACTIVE' },
  inferenceAPIsSupported: { converse: { sync: true, streaming: true } },
};
const inferenceProfile = {
  inferenceProfileId: 'us.' + opus.modelId,
  inferenceProfileName: 'US Claude Opus 5.5',
  status: 'ACTIVE',
  models: [{ modelArn: 'arn:aws:bedrock:us-east-2::foundation-model/' + opus.modelId }],
};

describe('Amazon Bedrock', () => {
  afterEach(() => sinon.restore());

  it('discovers compatible model and profile IDs across pages without invoking a model', async () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getString.withArgs('ai.llm.providers.amazon.region').returns('us-east-2');
    config.getString.withArgs('ai.llm.providers.amazon.apiKey').returns('fixture');

    const fetch = sinon.stub(globalThis, 'fetch').callsFake(async (url) => {
      const path = new URL(String(url));
      if (path.pathname === '/foundation-models') return Response.json({ modelSummaries: [opus] });

      return path.searchParams.has('nextToken')
        ? Response.json({ inferenceProfileSummaries: [inferenceProfile] })
        : Response.json({ inferenceProfileSummaries: [], nextToken: 'next page' });
    });
    const catalog = new BedrockCatalog(config);

    assert.deepEqual(await catalog.getModels(), []);
    sinon.assert.notCalled(fetch);

    config.getOptionalBoolean.returns(true);

    const [first, second] = await Promise.all([catalog.getModels(), catalog.getModels()]);

    assert.deepEqual(
      first.map((row) => row.id),
      ['amazon/us.anthropic.claude-opus-5-5'],
    );
    assert.equal(first, second);
    sinon.assert.calledThrice(fetch);
  });

  it('identifies a rejected API key without exposing the upstream error', async () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(true);
    config.getString.withArgs('ai.llm.providers.amazon.region').returns('us-east-2');
    config.getString.withArgs('ai.llm.providers.amazon.apiKey').returns('fixture');
    sinon.stub(globalThis, 'fetch').callsFake(async () =>
      Response.json({ Message: 'Authentication failed: private detail' }, { status: 403 }),
    );

    await assert.rejects(new BedrockCatalog(config).getModels(), {
      code: 'provider_authentication_failed',
      message: /^(?!.*private detail).+$/,
    });
  });

  it('does not serve a previously cached catalog after AWS revokes access', async () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptionalBoolean.returns(true);
    config.getString.withArgs('ai.llm.providers.amazon.region').returns('us-east-2');
    config.getString.withArgs('ai.llm.providers.amazon.apiKey').returns('fixture');
    const now = sinon.stub(Date, 'now').returns(0);
    const fetch = sinon.stub(globalThis, 'fetch').callsFake(async (url) =>
      new URL(String(url)).pathname === '/foundation-models'
        ? Response.json({ modelSummaries: [opus] })
        : Response.json({ inferenceProfileSummaries: [inferenceProfile] }),
    );
    const catalog = new BedrockCatalog(config);

    assert.equal((await catalog.getModels()).length, 1);

    now.returns(300_001);
    fetch.callsFake(async () => new Response(null, { status: 403 }));

    await assert.rejects(catalog.getModels(), { code: 'provider_access_denied' });

    fetch.callsFake(async () => new Response(null, { status: 503 }));

    await assert.rejects(catalog.getModels(), { code: 'provider_unavailable' });
  });

  it('excludes retired and non-Converse models while retaining direct on-demand routes', () => {
    const direct = { ...opus, inferenceTypesSupported: ['ON_DEMAND'] };

    const models = catalogModels(
      [
        direct,
        { ...direct, modelId: 'retired', modelLifecycle: { status: 'LEGACY' } },
        {
          ...direct,
          modelId: 'other',
          inferenceAPIsSupported: { converse: { sync: false, streaming: false } },
        },
      ],
      [],
    );

    assert.deepEqual(
      models.map((row) => row.providerModel),
      [opus.modelId],
    );
  });

  it('uses the foundation model limits for profiles and prefers live Converse metadata', () => {
    const [profile] = catalogModels([opus], [inferenceProfile]);
    const [live] = catalogModels([{ ...opus, converse: { maxTokensMaximum: 20_000 } }], [inferenceProfile]);
    const [other] = catalogModels([{ ...opus, modelId: 'vendor.other', inferenceTypesSupported: ['ON_DEMAND'] }], []);

    assert.equal(profile.maxContextLength, 1_000_000);
    assert.equal(profile.maxOutputTokens, 128_000);
    assert.equal(live.maxOutputTokens, 20_000);
    assert.equal(live.defaultSettings?.maxTokens, undefined);
    assert.equal(other.maxOutputTokens, undefined);
    assert.equal(other.defaultSettings?.maxTokens, 4_096);
  });

  it('uses the selected Claude profile exactly once and surfaces an AWS account denial', async () => {
    const config = sinon.createStubInstance(ConfigService);
    config.getString.withArgs('ai.llm.providers.amazon.region').returns('us-east-2');
    config.getString.withArgs('ai.llm.providers.amazon.apiKey').returns('fixture');
    const tools = sinon.createStubInstance(ToolProcessor);
    tools.getSchemasForTools.returns([]);
    const service = new BedrockService(config, sinon.createStubInstance(BedrockCatalog), tools);
    const denied = Object.assign(new Error('Unavailable for this account'), { $metadata: { httpStatusCode: 403 } });
    const send = sinon.stub(BedrockRuntimeClient.prototype, 'send').rejects(denied);
    const [model] = catalogModels([opus], [inferenceProfile]);

    await assert.rejects(
      service.complete([{ role: 'user', content: 'Hello' }], model, {
        model: model.id,
        userId: 'test-user',
        messages: [],
      }),
      { code: 'provider_access_denied' },
    );
    sinon.assert.calledOnce(send);

    const command = send.firstCall.args[0];

    assert.ok(command instanceof ConverseCommand);
    assert.equal(command.input.modelId, inferenceProfile.inferenceProfileId);
    assert.equal(command.input.inferenceConfig?.maxTokens, 128_000);
  });

  it('preserves system instructions and groups parallel tool results into one user turn', () => {
    const [model] = catalogModels([opus], [inferenceProfile]);

    const mapped = bedrockMessages(
      [
        { role: 'system', content: 'Be brief' },
        { role: 'user', content: 'Weather?' },
        {
          role: 'assistant',
          tool_calls: ['one', 'two'].map((id) => ({
            id,
            type: 'function',
            function: { name: 'weather', arguments: '{}' },
          })),
        },
        { role: 'tool', tool_call_id: 'one', content: 'Rain' },
        { role: 'tool', tool_call_id: 'two', content: 'Sun' },
      ],
      model,
    );

    assert.deepEqual(mapped.system, [{ text: 'Be brief' }]);
    assert.deepEqual(
      mapped.messages.map((row) => row.role),
      ['user', 'assistant', 'user'],
    );
    assert.deepEqual(
      mapped.messages.at(-1)?.content?.map((block) => block.toolResult?.toolUseId),
      ['one', 'two'],
    );
  });

  it('rejects truncated tool calls and incomplete streams', async () => {
    assert.throws(() =>
      bedrockCompletion(
        {
          $metadata: {},
          stopReason: 'max_tokens',
          usage: undefined,
          metrics: undefined,
          output: {
            message: {
              role: 'assistant',
              content: [{ toolUse: { name: 'lookup', toolUseId: '1', input: {} } }],
            },
          },
        },
        false,
      ),
      { code: 'llm_output_limit_reached' },
    );

    async function* interrupted(): AsyncGenerator<ConverseStreamOutput> {
      yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'partial' } } };
    }

    await assert.rejects(async () => {
      for await (const chunk of bedrockChunks(interrupted(), false)) assert.ok(chunk);
    }, { code: 'llm_response_incomplete' });
  });
});
