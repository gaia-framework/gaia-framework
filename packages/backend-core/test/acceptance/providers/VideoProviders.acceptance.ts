import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import sinon from 'sinon';
import sharp from 'sharp';
import { ConfigService } from '@gaia-framework/config';
import { GoogleVideoGenerationProvider } from '../../../src/core/infrastructure/ai/videos/google/GoogleVideoGenerationProvider.js';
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
