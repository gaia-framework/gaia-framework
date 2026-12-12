import { strict as assert } from 'node:assert';
import { ConfigService } from '@gaia-framework/config';
import OpenAI from 'openai';
import type { ResponseCreateParamsNonStreaming } from 'openai/resources/responses/responses.js';
import sinon from 'sinon';
import type { RedisClientManager, RedisConnection } from '../../../../../../../shared/cache/redis/RedisClientManager.js';
import type { VideoUnderstandingCapabilities } from '../../../../../../domain/models/llms/LLMInfo.js';
import type { ContentMediaService } from '../../../../../../domain/ports/services/media/ContentMediaService.js';
import { openAIVideoPolicy } from '../OpenAIVideoPolicy.js';
import { OpenAIConversationMedia } from './OpenAIConversationMedia.js';
import { OpenAIHostedVideoFiles } from './OpenAIHostedVideoFiles.js';

type Upload = Parameters<OpenAIHostedVideoFiles['resolve']>[0];
const bytes = Buffer.from([1, 2, 3, 4]);

function fixture() {
  const uploads: FormData[] = [];
  const retrieved: string[] = [];
  const get = sinon.stub().callsFake((id: string) => Response.json({ id, expires_at: Date.now() / 1000 + 3600 }));
  const load = sinon.stub().resolves(bytes);
  const client = new OpenAI({
    apiKey: 'fixture-key', organization: 'organization-a', project: 'project-a',
    baseURL: 'https://provider.test/v1', maxRetries: 0,
    fetch: async (url, init) => {
      // The SDK probes custom transports before sending the first multipart body.
      if (String(url) === 'data:,') return new Response();
      if (init?.method === 'POST') {
        const body = await new Response(init.body).formData();
        uploads.push(body);
        const expires = Number(body.get('expires_after[seconds]'));
        return Response.json({ id: 'file-' + uploads.length, expires_at: Date.now() / 1000 + expires });
      }

      const id = String(url).split('/').at(-1)!;
      retrieved.push(id);
      return get(id);
    },
  });
  const upload: Upload = { client, userId: 'owner', mediaId: 'original', seconds: 3600, load };

  return { client, upload, load, uploads, retrieved, get };
}

// Model the lease owner's conditional publish and release, including Redis Cluster hash slots.
function sharedRedis() {
  const values = new Map<string, string>();
  const expires = new Map<string, number>();
  const connection = {
    get: async (key: string) => values.get(key) ?? null,
    set: sinon.spy(async (key: string, value: string, options: { NX: boolean; PX: number }) => {
      assert.equal(options.NX, true);
      assert.ok(options.PX > 0);
      if (values.has(key)) return null;
      values.set(key, value);
      return 'OK';
    }),
    eval: async (script: string, params: { keys: string[]; arguments: string[] }) => {
      const [key, lease] = params.keys;
      const [token, value, expiration] = params.arguments;
      assert.match(script, /== ARGV\[1\]/);
      if (values.get(lease ?? key) !== token) return null;
      if (!lease) return Number(values.delete(key));

      assert.equal(lease, key + ':upload');
      assert.match(key, /^openai:video:\{[a-f0-9]{64}\}$/);
      assert.match(script, /PXAT/);
      values.set(key, value);
      expires.set(key, Number(expiration));
      return 'OK';
    },
  };
  const manager: RedisClientManager = {
    getClient: () => connection as unknown as RedisConnection,
    connect: async () => {}, disconnect: async () => {}, isConnected: () => true,
  };

  return { manager, connection, values, expires };
}

describe('OpenAI hosted video files', () => {
  afterEach(() => sinon.restore());

  it('uploads an expiring MP4 once, revalidates it and refreshes at the expiry margin', async () => {
    const clock = sinon.useFakeTimers({ now: Date.UTC(2026, 1, 1), toFake: ['Date'] });
    const { upload, uploads, retrieved, load } = fixture();
    const files = new OpenAIHostedVideoFiles();

    assert.equal(await files.resolve(upload), 'file-1');
    const body = uploads[0];
    assert.equal(body.get('purpose'), 'user_data');
    assert.equal(body.get('expires_after[anchor]'), 'created_at');
    assert.equal(body.get('expires_after[seconds]'), '3600');
    const file = body.get('file');
    assert.ok(file instanceof File);
    assert.equal(file.name, 'video.mp4');
    assert.equal(file.type, 'video/mp4');
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);

    clock.tick(3_539_999);
    assert.equal(await files.resolve(upload), 'file-1');
    sinon.assert.calledOnce(load);
    clock.tick(1);
    assert.equal(await files.resolve(upload), 'file-2');
    assert.deepEqual(retrieved, ['file-1']);
    sinon.assert.calledTwice(load);
  });

  it('refreshes missing or near-expired files without duplicating uploads on provider errors', async () => {
    const { upload, get, uploads } = fixture();
    const files = new OpenAIHostedVideoFiles();
    get.withArgs('file-1').callsFake(() => Response.json({}, { status: 404 }));
    get.withArgs('file-2').callsFake(() => Response.json({ id: 'file-2', expires_at: Date.now() / 1000 + 30 }));
    get.withArgs('file-3').callsFake(() => Response.json({}, { status: 403 }));

    assert.equal(await files.resolve(upload), 'file-1');
    assert.equal(await files.resolve(upload), 'file-2');
    assert.equal(await files.resolve(upload), 'file-3');
    await assert.rejects(files.resolve(upload), { status: 403 });
    assert.equal(uploads.length, 3);
  });

  it('rechecks GAIA access on every hosted turn before using a cached file', async () => {
    const { client, uploads, retrieved } = fixture();
    const files = new OpenAIHostedVideoFiles();
    const resolve = sinon.stub().resolves([{ type: 'video', mediaId: 'original' }]);
    const readChatVideo = sinon.stub().resolves(bytes);
    const media = { resolveContentMedia: resolve, readChatVideo } as unknown as ContentMediaService;
    const request: ResponseCreateParamsNonStreaming = {
      model: 'gpt-6.3-astra',
      input: [{ role: 'user', content: [{ type: 'input_video_reference', execution: 'client', video_id: 'original' }] }],
    };
    const original = structuredClone(request);
    const turn = () => new OpenAIConversationMedia('owner', media, 'server').prepareRequest(request, client, files);

    for (let index = 0; index < 2; index++) {
      assert.deepEqual((await turn()).input, [{
        type: 'message', role: 'user', content: [{ type: 'input_video_reference', execution: 'server', file_id: 'file-1' }],
      }]);
    }
    resolve.resolves([]);
    await assert.rejects(turn(), /original video is no longer available/);
    sinon.assert.alwaysCalledWithExactly(resolve, [{ type: 'video', mediaId: 'original' }], 'model_input', 'owner', 'defer');
    sinon.assert.calledThrice(resolve);
    sinon.assert.calledOnce(readChatVideo);
    assert.deepEqual(request, original);
    assert.equal(uploads.length, 1);
    assert.deepEqual(retrieved, ['file-1']);
  });

  it('coalesces concurrent standalone requests and clears failed reservations', async () => {
    const { upload, load } = fixture();
    const files = new OpenAIHostedVideoFiles();
    await assert.rejects(files.resolve(upload, AbortSignal.abort()), { name: 'AbortError' });
    sinon.assert.notCalled(load);
    load.onFirstCall().rejects(new Error('source unavailable'));
    await assert.rejects(files.resolve(upload), /source unavailable/);

    const result = await Promise.all([files.resolve(upload), files.resolve(upload)]);
    assert.deepEqual(result, ['file-1', 'file-1']);
    sinon.assert.calledTwice(load);
  });

  it('isolates each owner, media item, selected interval, lifetime and provider credential scope', async () => {
    const { upload, uploads } = fixture();
    const redis = sharedRedis();
    const files = new OpenAIHostedVideoFiles(redis.manager);
    const changes: Partial<Upload>[] = [
      { userId: 'other' }, { mediaId: 'other' }, { range: [1, 2] }, { range: [1, 3] }, { seconds: 1800 },
      { client: upload.client.withOptions({ apiKey: 'another-fixture-key' }) },
      { client: upload.client.withOptions({ project: 'project-b' }) },
      { client: upload.client.withOptions({ organization: 'organization-b' }) },
      { client: upload.client.withOptions({ baseURL: 'https://other.test/v1' }) },
    ];

    assert.equal(await files.resolve(upload), 'file-1');
    for (const change of changes) await files.resolve({ ...upload, ...change });
    assert.equal(await files.resolve(upload), 'file-1');
    assert.equal(uploads.length, changes.length + 1);
    assert.equal(redis.values.size, uploads.length);
  });

  it('shares a leased upload across workers, stores only its expiring reference and refreshes after expiry', async () => {
    const clock = sinon.useFakeTimers({ now: Date.UTC(2026, 1, 1), toFake: ['Date'] });
    const { upload, load } = fixture();
    const redis = sharedRedis();
    const workers = [new OpenAIHostedVideoFiles(redis.manager), new OpenAIHostedVideoFiles(redis.manager)];

    const ids = await Promise.all(workers.map(worker => worker.resolve(upload)));
    assert.deepEqual(ids, ['file-1', 'file-1']);
    sinon.assert.calledOnce(load);
    sinon.assert.calledTwice(redis.connection.set);
    assert.equal(redis.values.size, 1);
    const [[key, raw]] = redis.values;
    const expires = Date.now() + 3_540_000;
    assert.deepEqual(JSON.parse(raw), { id: 'file-1', expires });
    assert.equal(redis.expires.get(key), expires);

    clock.tick(3_540_000);
    assert.equal(await workers[1].resolve(upload), 'file-2');
    assert.equal(await workers[0].resolve(upload), 'file-2');
    sinon.assert.calledTwice(load);
  });

  it('treats malformed cache entries as misses without using invalid provider IDs', async () => {
    const { upload, retrieved } = fixture();
    const redis = sharedRedis();
    const files = new OpenAIHostedVideoFiles(redis.manager);
    await files.resolve(upload);
    const [key] = redis.values.keys();

    redis.values.set(key, '{');
    assert.equal(await files.resolve(upload), 'file-2');
    redis.values.set(key, JSON.stringify({ id: 'unexpected/value', expires: Date.now() + 90_000 }));
    assert.equal(await files.resolve(upload), 'file-3');
    assert.deepEqual(retrieved, []);
  });

  it('rejects invalid IDs and uploads without enough remaining lifetime and frees the upload lease', async () => {
    const { upload } = fixture();
    const redis = sharedRedis();
    const files = new OpenAIHostedVideoFiles(redis.manager);
    const now = Date.now() / 1000;

    for (const receipt of [
      { id: 'unexpected/value', expires_at: now + 3600 },
      { id: 'file-missing-expiry' },
      { id: 'file-expiring', expires_at: now + 30 },
    ]) {
      const client = upload.client.withOptions({ fetch: async () => Response.json(receipt) });
      await assert.rejects(files.resolve({ ...upload, client }), /usable expiring video/);
      assert.equal(redis.values.size, 0);
    }
    assert.equal(await files.resolve(upload), 'file-1');
  });

  it('does not publish a stale result or release a successor’s lease when ownership changes', async () => {
    const { upload } = fixture();
    const redis = sharedRedis();
    const files = new OpenAIHostedVideoFiles(redis.manager);
    const replacement = 'next-owner';
    const load = async () => {
      const [lock] = redis.values.keys();
      redis.values.set(lock, replacement);
      return bytes;
    };

    await files.resolve({ ...upload, load });
    assert.deepEqual([...redis.values.values()], [replacement]);
  });
});

describe('OpenAI video policy', () => {
  const reviewModes = ['auto', 'full', 'range'];
  afterEach(() => sinon.restore());

  function policy(settings?: Partial<VideoUnderstandingCapabilities>) {
    const config = sinon.createStubInstance(ConfigService);
    config.getOptional.withArgs('ai.llm.providers.openai.videoUnderstanding').returns(settings);
    return openAIVideoPolicy(config);
  }

  it('defaults to GAIA-only processing and omits hosted capabilities when hosting is disabled', () => {
    const local = { allowedExecutionModes: ['client'], defaultExecutionMode: 'client', reviewModes };
    assert.deepEqual(policy(), local);
    assert.deepEqual(policy({ allowedExecutionModes: ['client'], hostedFileExpirySeconds: 900 }), local);
  });

  it('uses the only allowed mode and applies the default lifetime when hosting is required', () => {
    assert.deepEqual(policy({ allowedExecutionModes: ['server'] }), {
      allowedExecutionModes: ['server'], defaultExecutionMode: 'server', reviewModes,
      maxHostedVideoBytes: 500000000, hostedFileExpirySeconds: 3600, hostedToolStrategy: 'separate_review',
    });
  });

  it('removes duplicate choices, honors explicit defaults and rejects a disallowed default', () => {
    assert.deepEqual(policy({
      allowedExecutionModes: ['client', 'server', 'client'], defaultExecutionMode: 'server', hostedFileExpirySeconds: 900,
    }), {
      allowedExecutionModes: ['client', 'server'], defaultExecutionMode: 'server', reviewModes,
      maxHostedVideoBytes: 500000000, hostedFileExpirySeconds: 900, hostedToolStrategy: 'separate_review',
    });
    assert.throws(() => policy({ allowedExecutionModes: ['client'], defaultExecutionMode: 'server' }), /defaultExecutionMode/);
  });
});
