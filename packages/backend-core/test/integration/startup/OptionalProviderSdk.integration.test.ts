import 'reflect-metadata';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import type { Innertube } from 'youtubei.js';
import { CohereClientLoader } from '../../../build/src/core/infrastructure/ai/cohere/CohereClientLoader.js';
import { YoutubeJsMediaService } from '../../../build/src/core/infrastructure/services/youtube/YoutubeJsMediaService.js';

describe('optional provider SDK startup integration', () => {
  it('constructs Cohere and YouTube adapters and reads metadata without resolving either vendor SDK', async function () {
    this.timeout(120_000);
    const modules = [
      '../../../build/src/core/infrastructure/ai/llm/providers/cohere/CohereService.js',
      '../../../build/src/core/infrastructure/ai/embedding/providers/cohere/CohereEmbeddingService.js',
      '../../../build/src/core/infrastructure/services/youtube/YoutubeJsMediaService.js',
    ].map(path => new URL(path, import.meta.url).href);
    const source = `
      import 'reflect-metadata';
      import assert from 'node:assert/strict';
      import { registerHooks } from 'node:module';
      const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
        if (specifier === 'cohere-ai' || specifier === 'youtubei.js') throw new Error('Metadata eagerly loaded ' + specifier);
        return nextResolve(specifier, context);
      } });
      globalThis.fetch = async () => { throw new Error('Network is forbidden in the metadata fixture'); };
      try {
        const [llm, embedding, youtube] = await Promise.all(${JSON.stringify(modules)}.map(url => import(url)));
        const config = { getString: () => 'fixture-key', getOptionalString: () => 'fixture-key', getOptionalBoolean: () => true };
        const chat = new llm.CohereService(config);
        assert.deepEqual(chat.getModels().map(model => model.id), ['cohere/command-a-plus-05-2026']);
        assert.equal(await chat.isValidModel('cohere/command-r-plus'), false);
        assert.equal(await chat.isValidModel('cohere/command-a-plus-05-2026'), true);
        await assert.rejects(chat.performRequest([], 'unsupported'), /Invalid model/);
        const embed = new embedding.CohereEmbeddingService(config);
        assert.equal(embed.getEmbeddingModels()[0].id, 'cohere/embed-v4.0');
        assert.equal(embed.isValidModel('embed-v4.0'), true);
        const disabled = new embedding.CohereEmbeddingService({ ...config, getOptionalBoolean: () => false });
        await assert.rejects(disabled.embed({}), error => error.code === 'embedding_configuration_error');
        const unconfigured = new embedding.CohereEmbeddingService({ ...config, getOptionalString: () => undefined });
        await assert.rejects(unconfigured.embed({}), error => error.code === 'embedding_configuration_error');
        const media = new youtube.YoutubeJsMediaService({ info() {}, warn() {}, error() {}, debug() {} }, config);
        assert.equal(media.getVideoId('https://youtu.be/fixture-id'), 'fixture-id');
      } finally { hooks.deregister(); }
    `;
    await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', source], {
      timeout: 120_000, windowsHide: true, maxBuffer: 65_536,
    });
  });
});

describe('installed Cohere SDK requests', () => {
  before(async function () {
    this.timeout(120_000);
    await import('cohere-ai');
  });

  it('uses both installed SDK clients through controlled fetch without network', async () => {
    const requests: { path: string; authorization: string | null; body: unknown }[] = [];
    const fixtureFetch: typeof fetch = async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      assert.equal(url.origin, 'https://cohere.invalid');
      requests.push({ path: url.pathname, authorization: request.headers.get('authorization'), body: await request.json() });
      return new Response(JSON.stringify(url.pathname === '/v2/embed'
        ? { id: 'embed-fixture', embeddings: { float: [[0.5, 0.25]] }, texts: ['hello'] }
        : { id: 'chat-fixture', message: { role: 'assistant', content: [{ type: 'text', text: 'fixture reply' }] }, finish_reason: 'COMPLETE' }),
      { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const options = { token: 'fixture-key', baseUrl: 'https://cohere.invalid', fetch: fixtureFetch, maxRetries: 0 };
    let creations = 0;
    const embedding = new CohereClientLoader(({ CohereClient }) => { creations++; return new CohereClient(options); });
    const chat = new CohereClientLoader(({ CohereClientV2 }) => { creations++; return new CohereClientV2(options); });
    const [first, second, llm] = await Promise.all([embedding.getClient(), embedding.getClient(), chat.getClient()]);
    assert.equal(first, second);
    assert.equal(creations, 2);
    const vector = await first.v2.embed({ texts: ['hello'], model: 'embed-v4.0', inputType: 'search_query', embeddingTypes: ['float'], outputDimension: 256 });
    const reply = await llm.chat({ model: 'command-a-plus-05-2026', messages: [{ role: 'user', content: 'hello' }] });
    assert.deepEqual(vector.embeddings.float, [[0.5, 0.25]]);
    assert.equal(reply.message.content?.[0].type, 'text');
    assert.deepEqual(requests, [
      { path: '/v2/embed', authorization: 'Bearer fixture-key', body: { texts: ['hello'], model: 'embed-v4.0', input_type: 'search_query', embedding_types: ['float'], output_dimension: 256 } },
      { path: '/v2/chat', authorization: 'Bearer fixture-key', body: { model: 'command-a-plus-05-2026', messages: [{ role: 'user', content: 'hello' }], stream: false } },
    ]);
  });
});

describe('installed YouTube SDK initialization', () => {
  let service: YoutubeJsMediaService;
  let sandbox: sinon.SinonSandbox;

  before(async function () {
    this.timeout(120_000);
    await import('youtubei.js');
  });

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalNumber.withArgs('ai.youtube.decipherTimeoutMs').returns(20);
    service = new YoutubeJsMediaService({
      info: sandbox.stub(), warn: sandbox.stub(), error: sandbox.stub(), debug: sandbox.stub(),
    }, config);
  });

  afterEach(() => { sandbox.restore(); });

  it("configures YouTube.js decipher script evaluation", async () => {
    const { Innertube, Platform } = await import("youtubei.js");
    sandbox.stub(globalThis, "fetch").rejects(new Error("Network is forbidden in the client fixture"));
    const client = { getInfo: sandbox.stub().rejects(new Error("No fixture transcript")) };
    sandbox.stub(Innertube, "create").resolves(client as unknown as Innertube);
    await service.getTranscript("video-id");
    const result = await Platform.shim.eval({
      output: "return { n: decodeURIComponent('abc'), sig: encodeURIComponent('xyz') };",
      exported: [],
    }, {});

    expect(result).to.deep.equal({ n: "abc", sig: "xyz" });
    expect(() => Platform.shim.eval({ output: 'while (true) {}', exported: [] }, {})).to.throw(/timed out/);
  });

  it("creates one client for concurrent first operations with the existing session options", async () => {
    const { Innertube, Platform, UniversalCache } = await import("youtubei.js");
    sandbox.stub(globalThis, "fetch").rejects(new Error("Network is forbidden in the client fixture"));
    const client = { getInfo: sandbox.stub().rejects(new Error("No fixture transcript")) };
    const create = sandbox.stub(Innertube, "create").callsFake(async options => {
      expect(options?.cache).to.be.instanceOf(UniversalCache);
      expect(options?.generate_session_locally).to.equal(true);
      expect(await Platform.shim.eval({ output: "return 42;", exported: [] }, {})).to.equal(42);
      return client as unknown as Innertube;
    });

    await Promise.all([service.getTranscript("first"), service.getTranscript("second")]);
    await service.getTranscript("third");

    expect(create.calledOnce).to.equal(true);
    expect(client.getInfo.callCount).to.equal(3);
  });

  it("retries failed client initialization while preserving the transcript failure result", async () => {
    const { Innertube } = await import("youtubei.js");
    sandbox.stub(globalThis, "fetch").rejects(new Error("Network is forbidden in the client fixture"));
    const create = sandbox.stub(Innertube, "create").rejects(new Error("Fixture initialization failure"));

    expect(await service.getTranscript("first")).to.be.null;
    expect(await service.getTranscript("second")).to.be.null;
    expect(create.calledTwice).to.equal(true);
  });
});
