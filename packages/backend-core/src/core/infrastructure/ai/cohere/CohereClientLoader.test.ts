import 'reflect-metadata';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import sinon from 'sinon';
import type { CohereClient, CohereClientV2 } from 'cohere-ai';
import { ConfigService } from '@gaia-framework/config';
import { CohereClientLoader } from './CohereClientLoader.js';
import { CohereService } from '../llm/providers/cohere/CohereService.js';
import { CohereEmbeddingService } from '../embedding/providers/cohere/CohereEmbeddingService.js';
import { createEmbeddingSpace, DEFAULT_EMBEDDING_PROFILE } from '../../../domain/models/embeddings/EmbeddingProfile.js';
import { EmbeddingFailure } from '../../../domain/models/embeddings/EmbeddingFailure.js';

function pendingClient<T>() {
  let resolve!: (client: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}

class ControlledLoader<T> extends CohereClientLoader<T> {
  creations = 0;

  constructor(private readonly pending: Promise<T>) {
    super(() => { throw new Error('Controlled loader must not import the SDK'); });
  }

  protected createClient(): Promise<T> {
    this.creations++;
    return this.pending;
  }
}

function configured() {
  const config = sinon.createStubInstance(ConfigService);
  config.getString.returns('fixture-key');
  config.getOptionalString.returns('fixture-key');
  config.getOptionalBoolean.returns(true);
  return config;
}

const embeddingSpace = createEmbeddingSpace({ ...DEFAULT_EMBEDDING_PROFILE, model: 'cohere/embed-v4.0', dimension: 256 });

describe('Cohere deferred clients', () => {
  it('cancels one subscriber without cancelling shared initialization and removes listeners', async () => {
    const pending = pendingClient<object>();
    const loader = new ControlledLoader(pending.promise);
    const controller = new AbortController();
    const cancelled = loader.getClient(controller.signal);
    const remaining = loader.getClient();

    assert.equal(getEventListeners(controller.signal, 'abort').length, 1);
    const reason = new Error('Caller cancelled');

    controller.abort(reason);
    await assert.rejects(cancelled, error => error === reason);
    const client = {};

    pending.resolve(client);
    assert.equal(await remaining, client);
    assert.equal(await loader.getClient(), client);
    assert.equal(loader.creations, 1);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  });

  it('keeps initialization failure identity for subscribers and later calls', async () => {
    const pending = pendingClient<object>();
    const loader = new ControlledLoader(pending.promise);
    const controller = new AbortController();
    const first = loader.getClient(controller.signal);
    const failure = new Error('Fixture initialization failure');

    pending.reject(failure);
    await Promise.all([first, loader.getClient()].map(result => assert.rejects(result, error => error === failure)));
    assert.equal(loader.creations, 1);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  });

  it('does not initialize for a pre-aborted caller and removes listeners on success', async () => {
    const loader = new ControlledLoader(Promise.resolve({}));
    const controller = new AbortController();

    controller.abort();
    await assert.rejects(loader.getClient(controller.signal), error => error === controller.signal.reason);
    assert.equal(loader.creations, 0);
    const active = new AbortController();

    await loader.getClient(active.signal);
    assert.equal(getEventListeners(active.signal, 'abort').length, 0);
  });

  it('handles a shared failure after one subscriber has cancelled', async () => {
    const pending = pendingClient<object>();
    const loader = new ControlledLoader(pending.promise);
    const controller = new AbortController();
    const cancelled = loader.getClient(controller.signal);
    const remaining = loader.getClient();

    controller.abort();
    await assert.rejects(cancelled, error => error === controller.signal.reason);
    const failure = new Error('Initialization failed after cancellation');
    const rejected = assert.rejects(remaining, error => error === failure);

    pending.reject(failure);
    await rejected;
    await new Promise<void>(resolve => setImmediate(resolve));
  });

  it('preserves chat model mapping, tools, response and request cancellation options', async () => {
    const service = new CohereService(configured());
    const response = { message: { content: [{ text: 'fixture' }] } };
    const chat = sinon.stub().resolves(response);

    sinon.stub(service['clientLoader'], 'getClient').resolves({ chat } as unknown as CohereClientV2);
    const controller = new AbortController();
    const messages = [{ role: 'user' as const, content: 'hello' }];
    const tools = [{ name: 'fixture' }];

    assert.equal(await service.performRequest(messages, 'cohere/command-a-plus-05-2026', tools, controller.signal), response);
    assert.deepEqual(chat.firstCall.args, [{
      messages,
      model: 'command-a-plus-05-2026',
      tools,
      maxTokens: undefined,
      temperature: undefined,
      p: undefined
    }, { abortSignal: controller.signal, maxRetries: 0 }]);
    assert.equal(await service.performRequest(messages, 'cohere/command-a-plus-05-2026'), response);
    assert.deepEqual(chat.secondCall.args[1], { maxRetries: 0 });
  });

  it('retains constructor config validation and rejects invalid chat models before client initialization', async () => {
    const config = configured();

    config.getString.throws(new Error('Missing configured token'));
    assert.throws(() => new CohereService(config), /Missing configured token/);
    const service = new CohereService(configured());
    const getClient = sinon.stub(service['clientLoader'], 'getClient').rejects(new Error('Client must remain unused'));

    await assert.rejects(service.performRequest([], 'unsupported'), /Invalid model/);
    assert.equal(getClient.called, false);
  });

  it('maps cancellation while embedding client initialization is pending', async () => {
    const service = new CohereEmbeddingService(configured());
    const pending = pendingClient<CohereClient>();
    const loader = new ControlledLoader(pending.promise);

    Object.defineProperty(service, 'clientLoader', { value: loader });
    const controller = new AbortController();
    const result = service.embed({ text: 'hello', space: embeddingSpace, purpose: 'query', abortSignal: controller.signal });

    controller.abort();
    await assert.rejects(result, error => error instanceof EmbeddingFailure && error.code === 'embedding_cancelled');
    const embed = sinon.stub().resolves({ embeddings: { float: [[0.5]] } });

    pending.resolve({ v2: { embed } } as unknown as CohereClient);
    const [vector] = await service.embed({ text: 'hello', space: embeddingSpace, purpose: 'query' });

    assert.deepEqual(vector.embedding, [0.5]);
    assert.equal(embed.calledOnce, true);
    assert.equal(loader.creations, 1);
  });

  it('preserves embedding request cancellation options and provider failure mapping', async () => {
    const service = new CohereEmbeddingService(configured());
    const embed = sinon.stub().rejects({ status: 429 });

    sinon.stub(service['clientLoader']!, 'getClient').resolves({ v2: { embed } } as unknown as CohereClient);
    const controller = new AbortController();

    await assert.rejects(service.embed({ text: 'hello', space: embeddingSpace, purpose: 'query', abortSignal: controller.signal }),
      error => error instanceof EmbeddingFailure && error.code === 'embedding_rate_limited' && error.retryable);
    assert.deepEqual(embed.firstCall.args[1], { abortSignal: controller.signal });
  });
});
