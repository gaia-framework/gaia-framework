import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import sinon from 'sinon';
import sharp from 'sharp';
import { ConfigService } from '@gaia-framework/config';
import { GoogleVideoGenerationProvider } from '../../../src/core/infrastructure/ai/videos/google/GoogleVideoGenerationProvider.js';
import { MetaVideoGenerationProvider } from '../../../src/core/infrastructure/ai/videos/meta/MetaVideoGenerationProvider.js';
import { META_VIDEO_MODEL } from '../../../src/core/domain/models/videos/MetaVideoModels.js';
import { createAcceptanceBudget } from './support/ProviderRequestBudget.ts';
import { providerCredential } from './support/ProviderAcceptanceConfiguration.ts';
import type { ResolvedVideoReference } from '../../../src/core/domain/models/videos/VideoGenerationRequest.js';

const acceptance = process.env.GAIA_RUN_VIDEO_PROVIDER_ACCEPTANCE === 'true' ? describe : describe.skip;

acceptance('Google Omni video provider', function () {
  this.timeout(650_000);
  const scenarios = ['text', 'references'] as const;
  let sandbox: sinon.SinonSandbox;
  beforeEach(() => { sandbox = sinon.createSandbox(); });
  afterEach(() => sandbox.restore());

  for (const scenario of scenarios) {
    it(`returns a validated original MP4 for ${scenario} input without creation retries`, async function () {
      const selected = process.env.GAIA_VIDEO_PROVIDER_CASES?.split(',') ?? ['text'];
      assert(selected.every(value => scenarios.includes(value as typeof scenarios[number])), 'Unknown video acceptance case');
      if (!selected.includes(scenario)) return this.skip();

      const key = providerCredential('google', process.env);
      const output = process.env.GAIA_VIDEO_PROVIDER_OUTPUT_DIRECTORY;
      assert(output && isAbsolute(output), 'Set an absolute, private video evidence directory');
      const reserve = createAcceptanceBudget(output, { requestLimit: 2, imageLimit: 0 });
      const config = sandbox.createStubInstance(ConfigService);
      config.getBoolean.withArgs('ai.videos.providers.google.enabled').returns(true);
      config.getString.withArgs('ai.videos.providers.google.apiKey').returns(key);
      const provider = new GoogleVideoGenerationProvider(config);
      let references: ResolvedVideoReference[] | undefined;

      if (scenario === 'references') {
        const bytes = await sharp({ create: { width: 640, height: 360, channels: 3, background: 'orange' } }).png().toBuffer();
        references = ['firstFrame', 'lastFrame'].map(role => ({
          mediaId: 'synthetic-frame', role: role as 'firstFrame' | 'lastFrame', bytes, mimeType: 'image/png',
        }));
      }

      await reserve('google/gemini-omni-1.1-flash', 0, `video-${scenario}`);
      const bytes = await provider.generateVideo({
        userId: 'provider-acceptance', model: 'google/gemini-omni-1.1-flash',
        prompt: 'A short continuous shot of an orange ball rolling slowly on a white table. No people, text or dialogue.',
        aspectRatio: '16:9', resolution: '360p', references, abortSignal: AbortSignal.timeout(600_000),
      });
      assert(bytes.length > 0);
      await mkdir(output, { recursive: true });
      await writeFile(join(output, `omni-${scenario}.mp4`), bytes);
    });
  }
});

const museAcceptance = process.env.GAIA_RUN_MUSE_VIDEO_ACCEPTANCE === 'true' ? describe : describe.skip;

museAcceptance('Meta Muse Video 2 provider', function () {
  this.timeout(1_250_000);

  it('creates an MP4 and optionally edits or continues it using the returned bytes', async () => {
    const output = process.env.GAIA_VIDEO_PROVIDER_OUTPUT_DIRECTORY;
    const followUp = process.env.GAIA_MUSE_VIDEO_FOLLOW_UP;
    assert(output && isAbsolute(output), 'Set an absolute, private video evidence directory');
    if (followUp !== undefined && followUp !== 'edit' && followUp !== 'extend') {
      throw new Error('Choose edit or extend');
    }

    const key = providerCredential('meta', process.env);
    const reserve = createAcceptanceBudget(output, { requestLimit: 2, imageLimit: 0 });
    const sandbox = sinon.createSandbox();

    try {
      const config = sandbox.createStubInstance(ConfigService);
      config.getOptionalBoolean.withArgs('ai.videos.providers.meta.enabled').returns(true);
      config.getOptionalString.withArgs('ai.videos.providers.meta.apiKey').returns(key);
      const provider = new MetaVideoGenerationProvider(config);
      const request = { userId: 'provider-acceptance', model: META_VIDEO_MODEL, duration: 4 };

      await reserve(META_VIDEO_MODEL, 0, 'muse-generate');
      const clip = await provider.generateVideo({
        ...request,
        prompt: 'A paper boat drifting on a calm lake. Gentle waves lap against the shore.',
      });
      await writeFile(join(output, 'muse-generate.mp4'), clip);
      if (!followUp) return;

      await reserve(META_VIDEO_MODEL, 0, 'muse-' + followUp);
      const result = await provider.generateVideo({
        ...request,
        operation: followUp,
        prompt: followUp === 'edit'
          ? "Make @Video1 a watercolor painting.\nKeep @Video1's original audio unchanged."
          : 'Continue the previous video as the boat drifts past a lighthouse.',
        references: [{ mediaId: 'synthetic-boat', role: 'reference', mimeType: 'video/mp4', bytes: clip }],
      });

      await writeFile(join(output, 'muse-' + followUp + '.mp4'), result);
    } finally {
      sandbox.restore();
    }
  });
});
