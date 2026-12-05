import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { describe, it } from 'mocha';
import sinon from 'sinon';
import sharp from 'sharp';
import { GoogleGenAI, type Content, type GenerateContentResponse } from '@google/genai';
import { ConfigService } from '@gaia-framework/config';
import { ToolProcessor } from '../../../src/core/infrastructure/ai/tools/processing/ToolProcessor.js';
import { GoogleAIService } from '../../../src/core/infrastructure/ai/llm/providers/google/GoogleAIService.js';
import { GoogleAIImageGenerationProvider } from '../../../src/core/infrastructure/ai/images/google/GoogleAIImageGenerationProvider.js';
import { GeminiChatMessageMapper } from '../../../src/core/infrastructure/mappers/chat/google/GeminiChatMessageMapper.js';
import { getGoogleModelProfile, type GoogleModelProfile } from '../../../src/core/infrastructure/ai/llm/providers/google/GoogleConfig.js';
import { createAcceptanceBudget } from './support/ProviderRequestBudget.ts';
import { providerCredential } from './support/ProviderAcceptanceConfiguration.ts';
import { acceptanceImageExtension } from './support/DecodedImageFormat.ts';

const enabled = process.env.GAIA_RUN_GOOGLE_MODEL_ACCEPTANCE === 'true';
const marker = 'ORCHID724';

(enabled ? describe : describe.skip)('Google catalog model compatibility', function () {
  this.timeout(190_000);
  const output = process.env.GAIA_GOOGLE_MODEL_OUTPUT_DIRECTORY ?? '';
  const requestLimit = Number(process.env.GAIA_GOOGLE_MODEL_REQUEST_LIMIT ?? 64);
  const imageLimit = Number(process.env.GAIA_GOOGLE_MODEL_IMAGE_LIMIT ?? 12);
  const reserve = createAcceptanceBudget(output, { requestLimit, imageLimit });
  const selected = (process.env.GAIA_GOOGLE_ACCEPTANCE_MODELS ?? '').split(',').filter(Boolean);

  before(() => {
    assert(isAbsolute(output), 'An absolute private evidence directory is required');
    assert(requestLimit <= 128 && imageLimit <= 24, 'Provider acceptance must retain bounded request and image ceilings');
    assert(selected.length > 0, 'Select explicit catalog models for paid acceptance');
    providerCredential('google', process.env);
  });

  for (const model of selected) {
    describe(model, () => {
      let sandbox: sinon.SinonSandbox;
      let service: GoogleAIService;
      let imageProvider: GoogleAIImageGenerationProvider;
      let profile: GoogleModelProfile;

      beforeEach(() => {
        profile = getGoogleModelProfile(model)!;
        assert(profile, 'Acceptance model must exist in the GAIA catalog');
        sandbox = sinon.createSandbox();
        const config = sandbox.createStubInstance(ConfigService);
        const tools = sandbox.createStubInstance(ToolProcessor);
        const apiKey = providerCredential('google', process.env);

        config.getString.returns(apiKey);
        config.getOptionalString.withArgs('ai.llm.providers.google.apiKey').returns(apiKey);
        tools.getSchemasForTools.callsFake(selectedTools => selectedTools?.length ? [{
          name: 'echo_marker',
          description: 'Return the synthetic acceptance marker.',
          parameters: { type: 'object', properties: {} },
        }] : []);
        service = new GoogleAIService({ info() {}, warn() {}, error() {}, debug() {} }, tools, config);
        const client = new GoogleGenAI({
          apiKey,
          httpOptions: {
            timeout: 180_000,
            retryOptions: { attempts: 1 },
            fetch: async (input, init) => {
              await reserve(profile.info.id, profile.kind === 'image' ? 1 : 0, 'generateContent');

              return fetch(input, init);
            },
          },
        });

        Reflect.set(service, 'client', client);
        imageProvider = new GoogleAIImageGenerationProvider(config);
        Reflect.set(imageProvider, 'ai', client);
      });

      afterEach(() => sandbox?.restore());

      if (getGoogleModelProfile(model)?.kind === 'image') {
        it('generates through the standalone image provider alias', async () => {
          const alias = imageProvider.getModels().find(entry => entry.providerModel === profile.info.providerModel);

          assert(alias, 'Native image model must retain its standalone generation alias');
          const images = await imageProvider.generateImages({
            model: alias.id,
            prompt: 'Create an original flat icon: a blue ellipse with a tiny orange square in the top left, on white.',
            numberOfImages: 1,
            size: '1024x1024',
          });

          assert.equal(images.length, 1);
          const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+=*)$/.exec(images[0]);

          assert(match, 'Standalone generation must return decodable image bytes');
          const bytes = Buffer.from(match[2], 'base64');

          await sharp(bytes).stats();
          await mkdir(output, { recursive: true });
          await writeFile(join(output, `${model.replaceAll('/', '-')}-standalone.${acceptanceImageExtension(match[1])}`), bytes);
        });

        it('generates and edits saved image bytes through native chat without function tools', async () => {
          const abortSignal = AbortSignal.timeout(180_000);
          const response = await service.getModelResponse([
            { role: 'user', parts: [{ text: 'Create an original flat icon: a large red circle on white, a tiny teal square in the upper left, and three uneven gray dots along the bottom. Return one image, not text or code.' }] },
          ], model, { tools: [], abortSignal });
          const generated = await saveImage(response, model, 'generation');
          const saved = await readFile(generated);
          const format = (await sharp(saved).metadata()).format;

          abortSignal.throwIfAborted();

          const edited = await service.getModelResponse([
            { role: 'user', parts: [
              { inlineData: { mimeType: `image/${format}`, data: saved.toString('base64') } },
              { text: 'Change only the red circle to blue. Preserve the shape and white background. Return one image.' },
            ] },
          ], model, { tools: [], abortSignal });
          const editedPath = await saveImage(edited, model, 'saved-reference-edit');
          const pixels = await sharp(await readFile(editedPath)).resize(1, 1).removeAlpha().raw().toBuffer();

          assert(pixels[2] > pixels[0] + 10, 'Saved-reference edit must be blue dominant');
        });

        return;
      }

      for (const streaming of [false, true]) {
        it(`returns text and usage through ${streaming ? 'native streaming' : 'completed generation'}`, async () => {
          const contents: Content[] = [{ role: 'user', parts: [{ text: `Reply ${marker} only.` }] }];
          const options = {
            tools: [],
            disableRetries: true,
            instructions: 'Follow the requested output exactly.',
            settings: { maxTokens: 4096, reasoningEffort: 'low' as const },
            abortSignal: AbortSignal.timeout(120_000),
          };
          let text = '';
          let usage: GenerateContentResponse['usageMetadata'];

          if (streaming) {
            for await (const chunk of await service.getModelResponseStream(contents, model, options)) {
              text += chunk.text ?? '';
              usage = chunk.usageMetadata ?? usage;
            }
          } else {
            const response = await service.getModelResponse(contents, model, options);

            text = response.text ?? '';
            usage = response.usageMetadata;
          }

          assert(text.includes(marker), 'Provider must return the requested marker');
          assert(usage && Number.isSafeInteger(usage.promptTokenCount));
        });
      }

      const selectedProfile = getGoogleModelProfile(model);
      if (selectedProfile?.generationPolicy !== 'gemini4') return;

      it('replays GAIA text history without durable provider metadata', async () => {
        const mapper = new GeminiChatMessageMapper();
        const priorAssistant = mapper.convertFromMessage({
          role: 'assistant', content: [{ type: 'text', text: `I will remember ${marker}.` }],
        });
        const response = await service.getModelResponse([
          { role: 'user', parts: [{ text: `The code word is ${marker}. Remember it.` }] },
          priorAssistant,
          { role: 'user', parts: [{ text: 'Reply with only the earlier code word.' }] },
        ], model, {
          tools: [],
          settings: { maxTokens: 4096, reasoningEffort: 'low' },
          abortSignal: AbortSignal.timeout(120_000),
        });

        assert(response.text?.includes(marker), 'Canonical history replay must retain the previous code word');
      });

      for (const reasoningEffort of selectedProfile.supportedThinkingLevels.filter(level => level !== 'low')) {
        it(`honors JSON output with ${reasoningEffort} thinking`, async () => {
          const response = await service.getModelResponse([
            { role: 'user', parts: [{ text: `Return an object with marker equal to ${marker}.` }] },
          ], model, {
            tools: [],
            settings: { maxTokens: 4096, reasoningEffort },
            outputSchema: { name: 'marker', schema: {
              type: 'object', properties: { marker: { type: 'string' } }, required: ['marker'], additionalProperties: false,
            } },
            abortSignal: AbortSignal.timeout(120_000),
          });

          assert.equal(JSON.parse(response.text ?? '{}').marker, marker);
        });
      }

      it('continues a signed native function turn with matching function identity', async () => {
        const contents: Content[] = [{ role: 'user', parts: [{ text: 'Call echo_marker once, then return its result verbatim. Do not guess the result.' }] }];
        const options = {
          tools: [{ name: 'echo_marker' }],
          settings: { maxTokens: 4096, reasoningEffort: 'low' as const },
          abortSignal: AbortSignal.timeout(120_000),
        };
        const callResponse = await service.getModelResponse(contents, model, options);
        const turn = callResponse.candidates?.[0]?.content;
        const calls = callResponse.functionCalls;

        assert(turn && calls?.length === 1 && calls[0].name === 'echo_marker');
        const call = calls[0];
        const response = await service.getModelResponse([
          ...contents,
          turn,
          { role: 'user', parts: [{ functionResponse: { id: call.id, name: call.name, response: { result: marker } } }] },
        ], model, options);

        assert(response.text?.includes(marker), 'Continuation must consume the supplied tool result');
      });
    });
  }

  async function saveImage(response: GenerateContentResponse, model: string, suffix: string): Promise<string> {
    assert(!response.functionCalls?.length, 'Native image editing must not inject edit_image or any function call');
    const images = response.candidates?.[0]?.content?.parts?.flatMap(part => !part.thought && part.inlineData?.data ? [part.inlineData] : []) ?? [];

    assert.equal(images.length, 1, `Expected exactly one native image (finish=${response.candidates?.[0]?.finishReason ?? 'missing'}, parts=${response.candidates?.[0]?.content?.parts?.map(part => Object.keys(part).join(',')).join(';') ?? 'missing'})`);
    const bytes = Buffer.from(images[0].data!, 'base64');
    const metadata = await sharp(bytes).metadata();

    assert(metadata.width && metadata.height);
    await sharp(bytes).stats();
    await mkdir(output, { recursive: true });
    const destination = join(output, `${model.replaceAll('/', '-')}-${suffix}.${acceptanceImageExtension(metadata.format)}`);

    await writeFile(destination, bytes);

    return destination;
  }
});
