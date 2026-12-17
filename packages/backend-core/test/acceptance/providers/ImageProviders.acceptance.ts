import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, beforeEach, afterEach } from 'mocha';
import sinon from 'sinon';
import OpenAI from 'openai';
import sharp from 'sharp';
import { ConfigService } from '@gaia-framework/config';
import { OpenAIImageGenerationProvider } from '../../../src/core/infrastructure/ai/images/openai/OpenAIImageGenerationProvider.js';
import { MetaImageGenerationProvider } from '../../../src/core/infrastructure/ai/images/meta/MetaImageGenerationProvider.js';
import { GoogleAIImageGenerationProvider } from '../../../src/core/infrastructure/ai/images/google/GoogleAIImageGenerationProvider.js';
import { BlackForestLabsImageGenerationProvider } from '../../../src/core/infrastructure/ai/images/blackforestlabs/BlackForestLabsImageGenerationProvider.js';
import { BlackForestLabsImageEditingProvider } from '../../../src/core/infrastructure/ai/images/blackforestlabs/BlackForestLabsImageEditingProvider.js';
import { SafeHttpRemoteMediaFetcher } from '../../../src/core/infrastructure/services/media/SafeHttpRemoteMediaFetcher.js';
import { OpenAICompatibleImageEditingProvider } from '../../../src/core/infrastructure/ai/images/editing/OpenAICompatibleImageEditingProvider.js';
import type { ImageGenerationProvider } from '../../../src/core/domain/ports/ai/images/ImageGenerationProvider.js';
import type { ImageOutputOptions } from '../../../src/core/domain/models/images/ImageOutputOptions.js';
import { createAcceptanceBudget } from './support/ProviderRequestBudget.ts';
import { providerCredential, selectImageAcceptanceProviders, type AcceptanceProvider } from './support/ProviderAcceptanceConfiguration.ts';
import { animatedGifFramesDiffer } from './support/AnimatedGifMotion.ts';
import { acceptanceImageExtension } from './support/DecodedImageFormat.ts';

type ImageOutputFormat = NonNullable<ImageOutputOptions['outputFormat']>;

interface ImageCase {
    provider: AcceptanceProvider;
    model: string;
    format: ImageOutputFormat;
    edit: boolean;
    explicitSelectionOnly?: boolean;
}

const cases: readonly ImageCase[] = [
    { provider: 'openai', model: 'openai/gpt-image-2', format: 'png', edit: true },
    { provider: 'openai', model: 'openai/gpt-image-2.5-flare', format: 'webp', edit: true },
    { provider: 'openai', model: 'openai/gpt-image-2.5-sunburst', format: 'jpeg', edit: true },
    { provider: 'openai', model: 'openai/gpt-image-2.6-flare', format: 'png', edit: true },
    { provider: 'openai', model: 'openai/gpt-image-2.6-sunburst', format: 'webp', edit: true },
    { provider: 'openai', model: 'openai/gpt-image-2.6-flare', format: 'gif', edit: true },
    { provider: 'openai', model: 'openai/gpt-image-2.6-sunburst', format: 'gif', edit: true },
    { provider: 'meta', model: 'meta/muse-image-1.0', format: 'png', edit: true },
    { provider: 'meta', model: 'meta/muse-image-2.0', format: 'webp', edit: true, explicitSelectionOnly: true },
    { provider: 'google', model: 'google/nano-banana-2', format: 'png', edit: false },
    { provider: 'google', model: 'google/nano-banana-2.1', format: 'png', edit: false },
    { provider: 'bfl', model: 'bfl/flux-3.1-image', format: 'png', edit: true },
];
const providerSuite = process.env.GAIA_RUN_IMAGE_PROVIDER_ACCEPTANCE === 'true' ? describe : describe.skip;

providerSuite('Image provider generation and byte editing', function () {
    this.timeout(190000);
    const output = process.env.GAIA_IMAGE_PROVIDER_OUTPUT_DIRECTORY
        ?? fileURLToPath(new URL('../../../../../out/provider-images/', import.meta.url));
    const reserve = createAcceptanceBudget(output, { requestLimit: 24, imageLimit: 18 });
    const providers = selectImageAcceptanceProviders(process.env.GAIA_IMAGE_ACCEPTANCE_PROVIDER);
    const mediaFetcher = new SafeHttpRemoteMediaFetcher({ warn: sinon.stub(), error: sinon.stub(), info: sinon.stub(), debug: sinon.stub() });
    let sandbox: sinon.SinonSandbox;
    let config: sinon.SinonStubbedInstance<ConfigService>;
    beforeEach(() => {
        assert(isAbsolute(output), 'Provider evidence directory must be absolute');
        sandbox = sinon.createSandbox();
        config = sandbox.createStubInstance(ConfigService);
        config.getOptionalBoolean.returns(true);
        config.getOptionalString.withArgs('ai.llm.providers.openai.apiKey').returns(process.env.OPENAI_API_KEY);
        config.getOptionalString.withArgs('ai.images.providers.meta.apiKey').returns(process.env.META_API_KEY);
        config.getOptionalString.withArgs('ai.images.providers.google.apiKey').returns(process.env.GOOGLE_AI_API_KEY);
        config.getOptionalString.withArgs('ai.images.providers.blackforestlabs.apiKey').returns(process.env.BLACKFORESTLABS_API_KEY);
        config.getString.callsFake(key => {
            const value = config.getOptionalString(key);
            assert(value, 'Selected image provider credentials must be explicitly configured');
            return value;
        });
    });
    afterEach(() => sandbox.restore());
    function generator(provider: ImageCase['provider']): ImageGenerationProvider {
        if (provider === 'meta')
            return new MetaImageGenerationProvider(config);
        if (provider === 'google')
            return new GoogleAIImageGenerationProvider(config);
        if (provider === 'bfl')
            return new BlackForestLabsImageGenerationProvider(config);
        const apiKey = providerCredential('openai', process.env);
        return new OpenAIImageGenerationProvider(new OpenAI({ apiKey, maxRetries: 0, logLevel: 'off' }), config);
    }
    async function verify(bytes: Buffer, format: ImageOutputFormat, label: string): Promise<void> {
        const animated = format === 'gif';
        const image = sharp(bytes, { animated, limitInputPixels: animated ? 64_000_000 : 8_294_400 });
        const metadata = await image.metadata();
        assert.equal(metadata.format, format);
        assert(metadata.width && metadata.height && bytes.length > 0);
        if (animated) {
            assert(metadata.pages && metadata.pages > 1 && metadata.pageHeight, 'GIF output must contain multiple frames');

            const decoded = await image.raw().toBuffer({ resolveWithObject: true });
            const frameBytes = decoded.info.width * metadata.pageHeight * decoded.info.channels;
            const framesDiffer = animatedGifFramesDiffer(decoded.data, frameBytes, metadata.pages);

            assert(framesDiffer, 'GIF output frames must visibly differ');
        } else {
            await image.stats();
        }
        await mkdir(output, { recursive: true });
        await writeFile(join(output, `${label}.${acceptanceImageExtension(metadata.format)}`), bytes);
    }
    for (const scenario of cases.filter(candidate => providers.includes(candidate.provider))) {
        if (scenario.explicitSelectionOnly && providers.length !== 1) continue;
        const label = `${scenario.model.replaceAll('/', '-')}-${scenario.format}`;
        it(`generates validated ${scenario.format} bytes with ${scenario.model}`, async () => {
            providerCredential(scenario.provider, process.env);
            const provider = generator(scenario.provider);
            assert(provider.getModels().some(model => model.id === scenario.model), 'Selected model must be available');
            await reserve(scenario.model, 1, 'generation');
            const abortSignal = AbortSignal.timeout(180000);
            const images = await provider.generateImages({ model: scenario.model,
                prompt: scenario.format === 'gif'
                    ? 'A flat blue circle moves gently left and right on a white background in a seamless loop.'
                    : 'A flat blue circle centered on a white background. Simple geometric test icon.',
                numberOfImages: 1, size: scenario.format === 'gif' ? 'auto' : '1024x1024',
                outputFormat: scenario.format, responseFormat: scenario.provider === 'bfl' ? 'url' : 'base64',
                abortSignal });
            assert.equal(images.length, 1);
            if (scenario.provider === 'bfl') {
                assert(URL.canParse(images[0]) && new URL(images[0]).protocol === 'https:', 'FLUX must return an HTTPS image URL');
                const { buffer } = await mediaFetcher.fetch(images[0], {
                    defaultMimeType: `image/${scenario.format}`, maximumBytes: 20_000_000, timeoutMs: 30_000, abortSignal,
                });
                await verify(buffer, scenario.format, `${label}-generation`);
                return;
            }
            const match = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/]+=*)$/.exec(images[0]);
            assert(match, 'Generation must return inline bytes for the requested private media input');
            await verify(Buffer.from(match[2], 'base64'), scenario.format, `${label}-generation`);
        });
        if (scenario.edit && scenario.provider !== 'google') {
            const editingProvider = scenario.provider;
            it(`edits supplied reference bytes with ${scenario.model}`, async () => {
                providerCredential(editingProvider, process.env);
                const provider = editingProvider === 'bfl'
                    ? new BlackForestLabsImageEditingProvider(config, mediaFetcher)
                    : new OpenAICompatibleImageEditingProvider(config, editingProvider);
                assert(provider.getModels().some(model => model.id === scenario.model), 'Selected editor must be available');
                const fixture = await sharp(Buffer.from('<svg width="1024" height="1024"><rect width="1024" height="1024" fill="white"/><circle cx="512" cy="512" r="280" fill="red"/></svg>')).png().toBuffer();
                await reserve(scenario.model, 1, 'byte-edit');
                const images = await provider.editImages({ model: scenario.model, images: [{ data: fixture, mimeType: 'image/png' }],
                    prompt: scenario.format === 'gif'
                        ? 'Change the red circle to vivid blue and make it gently pulse in a seamless loop. Keep the white background.'
                        : 'Change only the red circle to a vivid blue circle. Keep the white background.',
                    numberOfImages: 1, size: scenario.format === 'gif' ? 'auto' : '1024x1024',
                    outputFormat: scenario.format, abortSignal: AbortSignal.timeout(180000) });
                assert.equal(images.length, 1);
                await verify(images[0].data, scenario.format, `${label}-edit`);
                const pixel = await sharp(images[0].data).resize(1, 1).removeAlpha().raw().toBuffer();
                assert(pixel[2] > pixel[0] + 20, 'The edited synthetic circle must be blue dominant');
            });
        }
    }
});
