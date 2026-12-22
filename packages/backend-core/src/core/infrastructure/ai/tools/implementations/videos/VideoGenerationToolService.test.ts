import { wanModelCatalog, wanVideoRequest } from '../../../videos/alibaba/WanVideoRequest.js';
import { AlibabaVideoProvider } from '../../../videos/alibaba/AlibabaVideoProvider.js';
import { expect } from 'chai';
import { ConfigService } from '@gaia-framework/config';
import { rejects } from 'node:assert/strict';
import sinon from 'sinon';
import { VideoGenerationToolService } from './VideoGenerationToolService.js';
import { GoogleVideoGenerationProvider } from '../../../videos/google/GoogleVideoGenerationProvider.js';
import { ViduVideoGenerationProvider } from '../../../videos/vidu/ViduVideoGenerationProvider.js';
import { AzureVideoGenerationProvider } from '../../../videos/azure/AzureVideoGenerationProvider.js';
import { MiniMaxVideoGenerationProvider } from '../../../videos/minimax/MiniMaxVideoGenerationProvider.js';
import { MetaVideoGenerationProvider } from '../../../videos/meta/MetaVideoGenerationProvider.js';
import { SandVideoGenerationProvider } from '../../../videos/sand/SandVideoGenerationProvider.js';
import { DefaultContentMediaService } from '../../../../../application/services/media/DefaultContentMediaService.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import { withinRun, type Operation } from '../../../../../../shared/utils/diagnostics/RunOperations.js';
import { MediaAppServiceImpl } from '../../../../../application/services/media/MediaAppServiceImpl.js';
import { VideoGenerationRequestService } from '../../../../../application/services/media/VideoGenerationRequestService.js';
import { MediaRepositoryImpl } from '../../../../persistence/repositories/media/MediaRepositoryImpl.js';
import { WinstonLoggerService } from '../../../../services/logging/WinstonLoggerService.js';
import { OMNI_VIDEO_MODEL } from '../../../../../domain/models/videos/VideoGenerationRequest.js';
import { META_VIDEO_MODEL } from '../../../../../domain/models/videos/MetaVideoModels.js';
import { VideoGenerationFailure } from '../../../../../domain/models/videos/VideoGenerationRequest.js';
import { toModelVisibleToolFailure } from '../../executors/ToolExecutionFailure.js';
import { videoGenerationToolSchemas } from './schemas.js';

describe('Video tool selection and canonical persistence', () => {
  const sandbox = sinon.createSandbox();

  afterEach(() => sandbox.restore());

  it('rejects explicit empty, whitespace and unknown selections before any paid work', async () => {
    for (const model of ['', '   ', 'unknown', 'google/unknown', 'openai/sora-2', 'openai/sora-2-pro']) {
      const fixture = setup();

      await rejects(fixture.service.generateVideo({ prompt: 'A marble', model }, 'owner'), {
        code: 'video_model_unavailable',
        retryable: false,
        outcome: 'not_executed',
      });

      expect(fixture.prepare.called).to.equal(false);
      expect(fixture.google.generateVideo.called).to.equal(false);
      expect(fixture.azure.generateVideo.called).to.equal(false);
      expect(fixture.media.storeContentMedia.called).to.equal(false);
    }
  });

  it('closes the root paid tool contract against unsupported controls', () => {
    expect(videoGenerationToolSchemas.generate_video.parameters.additionalProperties).to.equal(
      false,
    );
    expect(videoGenerationToolSchemas.generate_video.parameters.properties.duration).to.include({
      type: 'integer',
    });
    expect(videoGenerationToolSchemas.generate_video.parameters.properties).not.to.have.property(
      'input_reference',
    );
  });

  function setup(googleEnabled = true, includeAlibaba = false) {
    const google = sandbox.createStubInstance(GoogleVideoGenerationProvider);

    Object.assign(google, { id: 'google' });
    const config = sandbox.createStubInstance(ConfigService);
    config.getOptionalBoolean.withArgs('ai.videos.providers.google.enabled').returns(googleEnabled);
    config.getString.withArgs('ai.videos.providers.google.apiKey').returns('fixture-google-key');
    const catalog = new GoogleVideoGenerationProvider(config);
    google.getModels.callsFake(() => catalog.getModels());
    google.generateVideo.resolves(new Uint8Array([1, 2]));
    const azure = sandbox.createStubInstance(AzureVideoGenerationProvider);
    Object.assign(azure, { id: 'azure' });
    azure.getModels.returns([
      {
        id: 'azure/sora-2',
        providerModel: 'sora-2',
        displayName: 'Sora',
        provider: 'Azure',
        type: 'video',
      },
    ]);
    azure.generateVideo.resolves(new Uint8Array([1, 2]));

    const miniMax = sandbox.createStubInstance(MiniMaxVideoGenerationProvider);
    Object.assign(miniMax, { id: 'minimax' });
    config.getOptionalBoolean.withArgs('ai.videos.providers.minimax.enabled').returns(true);
    config.getOptionalString.withArgs('ai.videos.providers.minimax.apiKey').returns('test-key');
    miniMax.getModels.returns(new MiniMaxVideoGenerationProvider(config, { fetch: sandbox.stub() }).getModels());
    miniMax.generateVideo.resolves(new Uint8Array([1, 2]));

    const vidu = sandbox.createStubInstance(ViduVideoGenerationProvider);
    Object.assign(vidu, { id: 'vidu' });
    config.getOptionalBoolean.withArgs('ai.videos.providers.vidu.enabled').returns(true);
    config.getOptionalString.withArgs('ai.videos.providers.vidu.apiKey').returns('test-key');
    vidu.getModels.returns(new ViduVideoGenerationProvider(config, { fetch: sandbox.stub() }).getModels());
    vidu.generateVideo.resolves(new Uint8Array([1, 2]));

    const sand = sandbox.createStubInstance(SandVideoGenerationProvider);
    Object.assign(sand, { id: 'sand-ai' });
    config.getOptionalBoolean.withArgs('ai.videos.providers.sand-ai.enabled').returns(true);
    config.getOptionalString.withArgs('ai.videos.providers.sand-ai.apiKey').returns('test-key');
    sand.getModels.returns(new SandVideoGenerationProvider(config, { fetch: sandbox.stub() }).getModels());
    sand.generateVideo.resolves(new Uint8Array([1, 2]));

    config.getOptionalBoolean.withArgs('ai.videos.providers.meta.enabled').returns(true);
    config.getOptionalString.withArgs('ai.videos.providers.meta.apiKey').returns('test-key');
    const meta = new MetaVideoGenerationProvider(config);
    const generateMeta = sandbox.stub(meta, 'generateVideo').resolves(new Uint8Array([1, 2]));

    const media = sandbox.createStubInstance(DefaultContentMediaService);

    media.storeContentMedia.resolves([{ type: 'video', mediaId: 'saved-video' }]);

    const repository = sandbox.createStubInstance(MediaRepositoryImpl);
    const logger = sandbox.createStubInstance(WinstonLoggerService);
    const originals = sandbox.createStubInstance(MediaAppServiceImpl);
    originals.downloadImage.resolves({ bytes: Buffer.from([1, 2]), mimeType: 'image/png', fileName: 'frame.png' });
    const alibaba = sandbox.createStubInstance(AlibabaVideoProvider);
    Object.assign(alibaba, { id: 'alibaba' });
    alibaba.getModels.returns(wanModelCatalog());
    alibaba.generateVideo.resolves(Buffer.from([1, 2]));
    const requestService = new VideoGenerationRequestService(originals);
    const prepare = sandbox.spy(requestService, 'prepare');

    return {
      service: new VideoGenerationToolService(
        [google, azure, miniMax, vidu, sand, meta, ...(includeAlibaba ? [alibaba] : [])],
        media,
        repository,
        logger,
        requestService,
      ),
      google,
      azure,
      miniMax,
      generateMeta,
      vidu,
      sand,
      media,
      repository,
      prepare,
      originals,
      alibaba,
    };
  }

  describe('Muse Video 2 attachments', () => {
    const model = META_VIDEO_MODEL;
    const prompt = 'Animate the boat and match the voice in @Audio1';
    const context = {
      userId: 'owner',
      triggerImageIds: ['boat', 'lake'],
      triggerVideoIds: ['clip'],
      triggerAudioIds: ['music', 'voice'],
    };
    const ref = (mediaId: string) => ({ mediaId, role: 'reference' as const });

    function withAttachments() {
      const test = setup();
      type Media = Awaited<ReturnType<MediaAppServiceImpl['getMedia']>>;

      for (const [id, type, mimeType] of [
        ['boat', 'image', 'image/png'],
        ['lake', 'image', 'image/png'],
        ['saved', 'image', 'image/png'],
        ['clip', 'video', 'video/mp4'],
        ['voice', 'audio', 'audio/webm'],
      ] as const) {
        test.originals.getMedia.withArgs(id, 'owner').resolves({
          id, type, mimeType, fileSize: 2, signedUrl: 'https://media.example/private',
        } as Media);
      }

      test.originals.inspectVideoReferenceClip.resolves({ duration: 6, bytes: Buffer.from([3, 4]) });
      return test;
    }

    it('resolves mixed aliases by type and position, preserving explicit order and saved IDs', async () => {
      const test = withAttachments();
      const references = ['attached:video:1', 'attached:image:2', 'saved', 'attached:audio:2'].map(ref);

      const result = await test.service.generateVideo({
        model, prompt, operation: 'edit', audioReferenceMode: 'voice', references,
        _context: { imageData: 'unrelated-projection' },
      }, 'owner', context);

      sinon.assert.calledOnce(test.generateMeta);
      const input = test.generateMeta.firstCall.args[0];
      expect(input).to.include({
        userId: 'owner', model, operation: 'edit', audioReferenceMode: 'voice', input_reference: undefined,
      });
      expect(input.references).to.deep.equal([
        { ...ref('clip'), mimeType: 'video/mp4', bytes: Buffer.from([3, 4]) },
        { ...ref('lake'), mimeType: 'image/png', bytes: Buffer.from([1, 2]) },
        { ...ref('saved'), mimeType: 'image/png', bytes: Buffer.from([1, 2]) },
        { ...ref('voice'), mimeType: 'audio/webm', bytes: Buffer.from([3, 4]) },
      ]);
      expect(references[0].mediaId).to.equal('attached:video:1');
      expect(result.videos).to.deep.equal([{ type: 'video', mediaId: 'saved-video' }]);
      sinon.assert.calledOnceWithExactly(test.repository.updateGenerationDetails, 'saved-video', {
        prompt, generationModel: model,
      });
    });

    it('uses only current images by default and respects an explicit empty list', async () => {
      const test = withAttachments();
      const request = { model, prompt: 'Animate the scene' };

      await test.service.generateVideo(request, 'owner', context);
      await test.service.generateVideo({ ...request, references: [] }, 'owner', context);

      expect(test.prepare.firstCall.args[2].references).to.deep.equal([ref('boat'), ref('lake')]);
      expect(test.generateMeta.secondCall.args[0].references).to.deep.equal([]);
      sinon.assert.calledTwice(test.originals.downloadImage);
      sinon.assert.notCalled(test.originals.inspectVideoReferenceClip);
    });

    it('rejects unavailable or duplicate turn references before reading media or generating', async () => {
      const test = setup();

      await rejects(test.service.generateVideo({
        model, prompt, references: [ref('attached:image:1'), ref('attached:audio:1')],
      }, 'owner', { ...context, triggerAudioIds: [] }), {
        code: 'video_reference_unavailable', outcome: 'not_executed', retryable: false,
      });
      await rejects(test.service.generateVideo({
        model, prompt, references: [ref('lake'), ref('attached:image:2')],
      }, 'owner', context), { code: 'invalid_video_options', outcome: 'not_executed' });

      sinon.assert.notCalled(test.originals.getMedia);
      sinon.assert.notCalled(test.generateMeta);
    });

    it('cannot use an explicit saved ID to bypass a selected time range', async () => {
      const test = withAttachments();
      const id = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
      const restricted = {
        ...context,
        triggerAudioIds: [],
        triggerVideoIds: [],
        rangeRestrictedMediaIds: ['voice', 'clip', id],
      };

      for (const alias of ['voice', ' clip ', id.toUpperCase(), id.replaceAll('-', ''), `{${id}}`, 'a0ee-bc99-9c0b-4ef8-bb6d-6bb9-bd38-0a11']) {
        await rejects(test.service.generateVideo({
          model, prompt, references: [ref(alias)],
        }, 'owner', restricted), { code: 'video_reference_unavailable', outcome: 'not_executed' });
      }

      sinon.assert.notCalled(test.prepare);
      sinon.assert.notCalled(test.originals.getMedia);
      sinon.assert.notCalled(test.generateMeta);
    });

    it('rejects aliases for the same reference before reading either copy', async () => {
      const test = withAttachments();
      const id = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';

      await rejects(test.service.generateVideo({
        model, prompt, references: [ref(id), ref(`{${id.toUpperCase()}}`)],
      }, 'owner', context), { code: 'invalid_video_options', outcome: 'not_executed' });

      sinon.assert.notCalled(test.originals.getMedia);
      sinon.assert.notCalled(test.generateMeta);
    });

    it('rejects copying a soundtrack during an extension and using Muse audio modes on other models', async () => {
      const test = setup(true, true);

      for (const selected of [model, OMNI_VIDEO_MODEL, 'alibaba/happywan', 'azure/sora-2']) {
        await rejects(test.service.generateVideo({
          model: selected, prompt, audioReferenceMode: 'soundtrack',
          ...(selected === model && { operation: 'extend' as const }),
          references: [ref('clip'), ref('voice')],
        }, 'owner'), { code: 'invalid_video_options', outcome: 'not_executed' });
      }

      sinon.assert.notCalled(test.originals.getMedia);
      sinon.assert.notCalled(test.originals.downloadImage);
      sinon.assert.notCalled(test.generateMeta);
      sinon.assert.notCalled(test.google.generateVideo);
      sinon.assert.notCalled(test.alibaba.generateVideo);
      sinon.assert.notCalled(test.azure.generateVideo);
    });
  });

  it('passes the requested Vidu duration with the current user’s first frame', async () => {
    const test = setup();
    const model = 'vidu/viduq4-preview';
    const args = { prompt: 'Animate the sail', model, duration: 16 };
    const context = { userId: 'owner', triggerImageIds: ['frame'] };

    await rejects(test.service.generateVideo({ ...args, duration: 2 }, 'owner', context),
      { code: 'invalid_video_options', outcome: 'not_executed' });
    sinon.assert.notCalled(test.originals.downloadImage);
    sinon.assert.notCalled(test.vidu.generateVideo);

    await test.service.generateVideo(args, 'owner', context);
    const input = test.vidu.generateVideo.firstCall.args[0];
    expect(input.duration).to.equal(16);
    expect(input.references?.[0]).to.include({ mediaId: 'frame', role: 'firstFrame' });
    sinon.assert.calledOnceWithMatch(test.originals.downloadImage, 'frame', 'owner');
  });

  it('preserves explicit Q4 frame roles and ordered guidance through generate_video', async () => {
    for (const roles of [['lastFrame', 'firstFrame'], ['reference', 'reference']] as const) {
      const test = setup();
      const references = roles.map((role, index) => ({ mediaId: 'owned-' + index, role }));
      await test.service.generateVideo({
        prompt: 'A sailboat by the lighthouse', model: 'vidu/viduq4-preview', references,
      }, 'owner');

      const prepared = test.vidu.generateVideo.firstCall.args[0].references;
      expect(prepared?.map(({ mediaId, role }) => ({ mediaId, role }))).to.deep.equal(references);
      sinon.assert.calledTwice(test.originals.downloadImage);
      sinon.assert.calledOnce(test.vidu.generateVideo);
    }
  });

  it('uses the Google tool default and returns only saved canonical media references', async () => {
    const test = setup();

    expect(await test.service.generateVideo({ prompt: 'A marble' }, 'owner')).to.deep.equal({
      videos: [{ type: 'video', mediaId: 'saved-video' }],
    });
    expect(test.google.generateVideo.calledOnce).to.equal(true);
    expect(test.azure.generateVideo.called).to.equal(false);
    expect(test.prepare.firstCall.args[1]).to.equal(OMNI_VIDEO_MODEL);
    expect(test.media.storeContentMedia.firstCall.args[1]).to.include({
      userId: 'owner',
      required: true,
    });
  });

  it('rejects an omitted model before generation when the default is disabled', async () => {
    const test = setup(false);
    await rejects(test.service.generateVideo({ prompt: 'A marble' }, 'owner'), {
      code: 'video_model_unavailable', retryable: false, outcome: 'not_executed',
    });
    expect(test.prepare.called).to.equal(false);
    expect(test.google.generateVideo.called).to.equal(false);
    expect(test.azure.generateVideo.called).to.equal(false);
  });

  it('lists and uses Azure when Google discovery fails', async () => {
    const test = setup();
    test.google.getModels.throws(new Error('offline'));
    const models = (await test.service.getModels()).split(', ');
    expect(models).to.include('azure/sora-2');
    expect(models).not.to.include(OMNI_VIDEO_MODEL);

    await test.service.generateVideo({ prompt: 'A marble', model: 'azure/sora-2' }, 'owner');
    sinon.assert.calledOnce(test.azure.generateVideo);
    sinon.assert.notCalled(test.google.generateVideo);
  });

  it('preserves explicit Azure selection when the Google default is disabled', async () => {
    const test = setup(false);
    await test.service.generateVideo({ prompt: 'A marble', model: 'azure/sora-2' }, 'owner');
    expect(test.azure.generateVideo.calledOnce).to.equal(true);
    expect(test.google.generateVideo.called).to.equal(false);
    expect(test.prepare.firstCall.args[1]).to.equal('azure/sora-2');
  });

  it('resolves the H3 trigger image for its owner and records the selected model on saved output', async () => {
    const test = setup(false);
    const model = 'minimax/MiniMax-H3-Highspeed';
    const prompt = 'Animate this image';

    await test.service.generateVideo(
      { prompt, model, _context: { imageData: 'external-projection' } },
      'owner',
      { userId: 'owner', triggerImageIds: ['selected-frame'] },
    );

    sinon.assert.calledOnceWithMatch(test.originals.downloadImage, 'selected-frame', 'owner');
    sinon.assert.calledOnce(test.miniMax.generateVideo);
    const input = test.miniMax.generateVideo.firstCall.args[0];
    expect(input.model).to.equal(model);
    expect(input.input_reference).to.equal(undefined);
    expect(input.references).to.deep.equal([
      { mediaId: 'selected-frame', role: 'firstFrame', bytes: Buffer.from([1, 2]), mimeType: 'image/png' },
    ]);
    expect(test.repository.updateGenerationDetails.firstCall.args).to.deep.equal([
      'saved-video', { prompt, generationModel: model },
    ]);
  });

  for (const model of [undefined, 'gemini-omni-1.1-flash']) {
    it(`uses saved Omni references with ${model ?? 'the default model'}`, async () => {
      const test = setup();

      await test.service.generateVideo(
        {
          prompt: 'A marble',
          model,
          references: [{ mediaId: 'owned', role: 'firstFrame' }],
          _context: { imageData: 'legacy-url' },
        },
        'owner',
      );

      expect(test.prepare.firstCall.args[1]).to.equal(OMNI_VIDEO_MODEL);
      expect(test.google.generateVideo.firstCall.args[0]).to.include({
        model: OMNI_VIDEO_MODEL,
        input_reference: undefined,
      });
      expect(test.repository.updateGenerationDetails.firstCall.args).to.deep.equal([
        'saved-video',
        { prompt: 'A marble', generationModel: OMNI_VIDEO_MODEL },
      ]);
    });
  }

  it('routes a chat image to the requested HappyWan model as a first frame or explicit reference', async () => {
    const test = setup(true, true);
    test.originals.getMedia.resolves({
      id: 'photo',
      type: 'image',
      fileSize: 2,
    } as Awaited<ReturnType<MediaAppServiceImpl['getMedia']>>);
    const context = { userId: 'owner', triggerImageIds: ['photo'] };
    for (const role of ['firstFrame', 'reference'] as const) {
      await test.service.generateVideo(
        {
          prompt: 'Animate the sailboat',
          model: 'alibaba/happywan',
          ...(role === 'reference' && {
            references: [{ mediaId: 'photo', role }],
          }),
        },
        'owner',
        context,
      );
      expect(
        test.alibaba.generateVideo.lastCall.args[0].references,
      ).to.deep.equal([
        {
          mediaId: 'photo',
          role,
          mimeType: 'image/png',
          bytes: Buffer.from([1, 2]),
        },
      ]);
    }
    sinon.assert.calledTwice(test.originals.getMedia);
    sinon.assert.notCalled(test.google.generateVideo);
  });

  it('uses the attached chat image as MAGI-2 guidance', async () => {
    const test = setup();
    test.originals.getMedia.resolves({
      id: 'photo',
      type: 'image',
      fileSize: 2,
    } as Awaited<ReturnType<MediaAppServiceImpl['getMedia']>>);

    await test.service.generateVideo(
      { prompt: 'Animate the paper sailboat', model: 'sand-ai/magi-2' },
      'owner',
      { userId: 'owner', triggerImageIds: ['photo'] },
    );

    expect(test.sand.generateVideo.firstCall.args[0].references).to.deep.equal([
      { mediaId: 'photo', role: 'reference', mimeType: 'image/png', bytes: Buffer.from([1, 2]) },
    ]);
    sinon.assert.notCalled(test.google.generateVideo);
  });

  for (const { id: model } of wanModelCatalog()) {
    it(`dispatches mixed references, edits and extensions through the chat tool for ${model}`, async () => {
      const test = setup(true, true);
      type Media = Awaited<ReturnType<MediaAppServiceImpl['getMedia']>>;
      const ref = (mediaId: string) => ({ mediaId, role: 'reference' as const });
      for (const [id, type, mimeType] of [
        ['boat', 'image', 'image/png'],
        ['lake', 'video', 'video/mp4'],
        ['waves', 'audio', 'audio/mpeg'],
      ] as const) {
        test.originals.getMedia.withArgs(id, 'owner').resolves({
          id, type, mimeType, fileSize: 2, signedUrl: `https://media.example/${id}`,
          signedUrlExpiresAt: '2099-01-01T00:00:00Z',
        } as Media);
      }
      test.originals.inspectVideoReferenceClip.resolves({ duration: 3 });
      for (const operation of ['generate', 'edit', 'extend'] as const) {
        const mixed = operation === 'generate';
        const references = (mixed ? ['lake', 'boat', 'waves'] : ['lake']).map(ref);
        const prompt = 'Follow the sailboat';
        const result = await test.service.generateVideo({
          model, prompt, operation, references, duration: operation === 'edit' ? -1 : 2, audio: false,
        }, 'owner', { userId: 'owner', triggerImageIds: ['unrelated'] });
        const payload = wanVideoRequest(test.alibaba.generateVideo.lastCall.args[0], model);
        expect(payload.input.media?.map(entry => entry.type)).to.deep.equal(
          mixed ? ['reference_video', 'reference_image', 'reference_audio'] : ['reference_video'],
        );
        expect(payload.input.media?.[0].url).to.equal('https://media.example/lake');
        expect(payload.parameters.audio).to.equal(false);
        if (model.startsWith('alibaba/happywan')) {
          expect(payload.parameters).to.have.property('reference_task_type', mixed ? 'reference' : operation);
        } else if (!mixed) {
          expect(payload.input.prompt).to.equal(`${operation === 'edit' ? 'Edit' : 'Extend'} Video 1. ${prompt}`);
        }
        expect(result.videos[0].mediaId).to.equal('saved-video');
      }
      sinon.assert.calledThrice(test.alibaba.generateVideo);
      sinon.assert.notCalled(test.google.generateVideo);
    });
  }

  it('downloads the single triggering image as the authenticated owner before dispatching the default video', async () => {
    const test = setup();
    await test.service.generateVideo({ prompt: 'Animate this image', _context: { imageData: 'provider-projection' } },
      'owner', { userId: 'owner', triggerImageIds: ['current-photo'] });
    sinon.assert.calledOnceWithMatch(test.originals.downloadImage, 'current-photo', 'owner');
    expect(test.google.generateVideo.firstCall.args[0].references).to.deep.equal([
      { mediaId: 'current-photo', role: 'firstFrame', bytes: Buffer.from([1, 2]), mimeType: 'image/png' },
    ]);
    expect(test.google.generateVideo.firstCall.args[0].input_reference).to.be.undefined;
  });

  it('stops before paid generation when the triggering image is unavailable to the owner', async () => {
    const test = setup();
    test.originals.downloadImage.rejects(new AppError(404, 'Missing image'));
    await rejects(test.service.generateVideo({ prompt: 'Animate this image' }, 'owner',
      { userId: 'owner', triggerImageIds: ['deleted-or-unowned'] }),
    { code: 'video_reference_unavailable', retryable: false, outcome: 'not_executed' });
    sinon.assert.notCalled(test.google.generateVideo);
  });

  it('requests a saved selection for ambiguous attachments or a provider-only image without a media ID', async () => {
    for (const triggerImageIds of [['first', 'second'], undefined]) {
      const test = setup();
      await rejects(test.service.generateVideo({ prompt: 'Animate this image', _context: { imageData: 'provider-projection' } },
        'owner', { userId: 'owner', triggerImageIds }),
      { code: 'video_reference_unavailable', outcome: 'not_executed', message: /Select one saved image/ });
      sinon.assert.notCalled(test.originals.downloadImage);
      sinon.assert.notCalled(test.google.generateVideo);
    }
  });

  it('respects explicit references and an explicit text-only request on a turn with images', async () => {
    const test = setup();
    const context = { userId: 'owner', triggerImageIds: ['current-a', 'current-b'] };
    await test.service.generateVideo({ prompt: 'Animate the selected subject', references: [{ mediaId: 'chosen', role: 'reference' }] },
      'owner', context);
    await test.service.generateVideo({ prompt: 'An unrelated text-only clip', references: [] }, 'owner', context);
    sinon.assert.calledOnceWithMatch(test.originals.downloadImage, 'chosen', 'owner');
    expect(test.google.generateVideo.secondCall.args[0].references).to.deep.equal([]);
  });

  it('retains the Azure Sora image context fallback and explicit reference precedence', async () => {
    for (const input_reference of [undefined, 'explicit-reference']) {
      const test = setup();

      await test.service.generateVideo({ model: 'azure/sora-2', prompt: 'Animate the selected image', input_reference,
        _context: { imageData: 'legacy-image-reference' } }, 'owner');

      expect(test.azure.generateVideo.firstCall.args[0].input_reference)
        .to.equal(input_reference ?? 'legacy-image-reference');
    }
  });

  it('ignores a projected legacy image when the triggering user message has no attachments', async () => {
    const test = setup();
    await test.service.generateVideo({ model: 'azure/sora-2', prompt: 'A text-only clip',
      _context: { imageData: 'unrelated-projection' } }, 'owner', { userId: 'owner', triggerImageIds: [] });
    expect(test.azure.generateVideo.firstCall.args[0].input_reference).to.be.undefined;
  });

  it('rejects missing authorization and cancelled results before storage', async () => {
    const test = setup();

    await rejects(test.service.generateVideo({ prompt: 'A marble' }), {
      code: 'video_auth_required',
    });

    expect(test.prepare.called).to.equal(false);

    const cancellation = new AbortController();

    test.google.generateVideo.callsFake(async () => {
      cancellation.abort();

      return new Uint8Array([1]);
    });

    await rejects(
      test.service.generateVideo({ prompt: 'A marble', model: OMNI_VIDEO_MODEL }, 'owner', {
        userId: 'owner',
        abortSignal: cancellation.signal,
      }),
      /do not repeat generation automatically/,
    );

    expect(test.media.storeContentMedia.called).to.equal(false);
  });

  it('preserves useful sanitized categories without inviting automatic paid retries', async () => {
    const test = setup();

    test.google.generateVideo.rejects(
      new VideoGenerationFailure('video_timeout', 504, 'Provider outcome uncertain.', true),
    );

    let failure: unknown;

    try {
      await test.service.generateVideo({ prompt: 'A marble', model: OMNI_VIDEO_MODEL }, 'owner');
    } catch (error) {
      failure = error;
    }

    expect(toModelVisibleToolFailure(failure)).to.deep.equal({
      ok: false,
      error: {
        code: 'video_timeout',
        message: 'Provider outcome uncertain.',
        retryable: false,
        outcome: 'unknown',
      },
    });
    expect(test.media.storeContentMedia.called).to.equal(false);
  });

  it('measures a rejected metadata write as a single failed save', async () => {
    const test = setup();
    const operations: Operation[] = [];
    test.repository.updateGenerationDetails.rejects(new Error('private metadata write'));
    await rejects(withinRun(() => test.service.generateVideo({ prompt: 'A marble', model: OMNI_VIDEO_MODEL }, 'owner'),
      batch => operations.push(...batch.operations)),
      { code: 'video_persistence_failed', retryable: false, outcome: 'unknown' });
    expect(operations.filter(op => op.kind === 'media').map(op => [op.name, op.status])).to.deep.equal([
      ['video_provider', 'completed'], ['video_save', 'failed'],
    ]);
    sinon.assert.calledOnce(test.google.generateVideo);
  });

  it('marks a completed paid result with failed storage as unknown and nonretryable', async () => {
    const test = setup();

    test.media.storeContentMedia.rejects(new Error('private storage details'));

    let failure: unknown;

    try {
      await test.service.generateVideo({ prompt: 'A marble', model: OMNI_VIDEO_MODEL }, 'owner');
    } catch (error) {
      failure = error;
    }

    expect(toModelVisibleToolFailure(failure)?.error).to.include({
      code: 'video_persistence_failed',
      retryable: false,
      outcome: 'unknown',
    });
    expect((failure as Error).message).not.to.include('private');
    expect(test.google.generateVideo.calledOnce).to.equal(true);
  });
});
