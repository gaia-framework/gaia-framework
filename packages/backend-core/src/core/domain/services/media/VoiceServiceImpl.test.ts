import assert from 'node:assert/strict';
import { expect } from 'chai';
import sinon from 'sinon';
import { TextToSpeechProvider } from '../../ports/speech/TextToSpeechProvider.js';
import { SpeechVoices, VoicePlatform } from '../../models/speech/SpeechVoices.js';
import { AzureTextToSpeechProvider } from '../../../infrastructure/ai/speech/tts/AzureTextToSpeechProvider.js';
import { OpenAITextToSpeechProvider } from '../../../infrastructure/ai/speech/tts/OpenAITextToSpeechProvider.js';
import VoiceServiceImpl from './VoiceServiceImpl.js';
import { VoiceService } from './VoiceService.js';
import { SpeechCloningProvider } from '../../ports/speech/SpeechCloningProvider.js';
import { VoiceRepository } from '../../ports/repositories/media/VoiceRepository.js';
import { SpeechProviderFactory } from '../../factories/speech/SpeechProviderFactory.js';
import { ElevenLabsCloningProvider } from '../../../infrastructure/ai/speech/cloning/ElevenLabsCloningProvider.js';
import { VoiceRepositoryImpl } from '../../../infrastructure/persistence/repositories/media/VoiceRepositoryImpl.js';
import { VoiceCloneFile } from '../../models/speech/VoiceCloneFile.js';
import { UserVoice } from '../../models/voices/UserVoice.js';

describe('VoiceServiceImpl', () => {
  let voiceService: VoiceService;
  let textToSpeechService1: sinon.SinonStubbedInstance<TextToSpeechProvider>;
  let textToSpeechService2: sinon.SinonStubbedInstance<TextToSpeechProvider>;
  let speechProviderFactoryStub: sinon.SinonStubbedInstance<SpeechProviderFactory>;
  let cloningProviderStub: sinon.SinonStubbedInstance<SpeechCloningProvider>;
  let voiceRepositoryStub: sinon.SinonStubbedInstance<VoiceRepository>;

  beforeEach(() => {
    textToSpeechService1 = sinon.createStubInstance(AzureTextToSpeechProvider);
    textToSpeechService2 = sinon.createStubInstance(OpenAITextToSpeechProvider);
    speechProviderFactoryStub = sinon.createStubInstance(SpeechProviderFactory);
    cloningProviderStub = sinon.createStubInstance(ElevenLabsCloningProvider);
    voiceRepositoryStub = sinon.createStubInstance<VoiceRepository>(VoiceRepositoryImpl);
    voiceRepositoryStub.reserveVoiceName.resolves(true);
    voiceRepositoryStub.releaseVoiceName.resolves();

    speechProviderFactoryStub.getCloningProvider.returns(cloningProviderStub);

    voiceService = new VoiceServiceImpl(
      [textToSpeechService1, textToSpeechService2],
      speechProviderFactoryStub,
      voiceRepositoryStub,
    );
  });

  describe('listVoices', () => {
    it('queries only requested providers and keeps unscoped Assistant discovery unchanged', async () => {
      textToSpeechService1.id = 'azure';
      textToSpeechService2.id = 'openai';
      textToSpeechService1.listVoices.resolves({ name: 'azure', voices: [] });
      textToSpeechService2.listVoices.resolves({ name: 'openai', voices: [] });

      const scoped = await voiceService.listVoices('user1', ['openai']);
      expect(scoped.platforms.map(platform => platform.name)).to.deep.equal(['openai']);
      sinon.assert.notCalled(textToSpeechService1.listVoices);

      const none = await voiceService.listVoices('user1', []);
      expect(none.platforms).to.deep.equal([]);

      const ordinary = await voiceService.listVoices('user1');
      expect(ordinary.platforms).to.have.length(2);
      sinon.assert.calledOnce(textToSpeechService1.listVoices);
      sinon.assert.calledTwice(textToSpeechService2.listVoices);
    });

    it('keeps healthy providers visible when another provider is unavailable', async () => {
      textToSpeechService1.id = 'azure';
      textToSpeechService1.listVoices.rejects(new Error('credential unavailable'));
      textToSpeechService2.listVoices.resolves({
        name: 'openai',
        voices: [{ name: 'alloy', gender: 'Unknown', language: 'en' }],
      });
      const result = await voiceService.listVoices('user1');
      expect(result.platforms[0]).to.deep.equal({ name: 'azure', voices: [] });
      expect(result.platforms[1].voices).to.have.length(1);
    });
    it('should return a list of speech voices from multiple services', async () => {
      const mockVoicePlatform1: VoicePlatform = {
        name: 'azure',
        voices: [
          { name: 'Voice1', gender: 'Male', language: 'en-US' },
          { name: 'Voice2', gender: 'Female', language: 'en-GB' },
        ],
      };

      const mockVoicePlatform2: VoicePlatform = {
        name: 'openai',
        voices: [
          { name: 'Voice3', gender: 'Female', language: 'fr-FR' },
          { name: 'Voice4', gender: 'Male', language: 'es-ES' },
        ],
      };

      textToSpeechService1.listVoices.resolves(mockVoicePlatform1);
      textToSpeechService2.listVoices.resolves(mockVoicePlatform2);

      const result: SpeechVoices = await voiceService.listVoices('user1');

      expect(result.platforms).to.have.lengthOf(2);
      expect(result.platforms).to.deep.include(mockVoicePlatform1);
      expect(result.platforms).to.deep.include(mockVoicePlatform2);
    });

    it('should handle an empty list of services gracefully', async () => {
      voiceService = new VoiceServiceImpl([], speechProviderFactoryStub, voiceRepositoryStub);

      const result: SpeechVoices = await voiceService.listVoices('user1');
      expect(result.platforms).to.have.lengthOf(0);
    });

    it('projects personal voices separately for each user of a frozen provider catalog', async () => {
      const systemVoice = { id: 'system-id', name: 'Narrator', gender: 'unknown', language: 'en' };
      const catalog = Object.freeze({ name: 'extension', voices: [systemVoice] });
      Object.freeze(catalog.voices);
      const provider: TextToSpeechProvider = {
        id: 'extension',
        supportsPersonalAndSystemVoices: true,
        listVoices: sinon.stub().resolves(catalog),
        synthesizeSpeech: sinon.stub(),
      };
      const personal = {
        id: 'one',
        provider: provider.id,
        userId: 'owner',
        name: systemVoice.name,
        externalVoiceId: 'private-id',
        createdAt: new Date(0),
      };
      voiceRepositoryStub.getVoicesByUser.withArgs('owner').resolves([
        personal,
        { ...personal, id: 'two', externalVoiceId: 'second-private-id', name: 'Personal' },
      ]);
      voiceRepositoryStub.getVoicesByUser.withArgs('other').resolves([]);
      voiceService = new VoiceServiceImpl([provider], speechProviderFactoryStub, voiceRepositoryStub);

      const owner = await voiceService.listVoices('owner');
      const other = await voiceService.listVoices('other');

      expect(owner.platforms[0].voices).to.deep.equal([
        { name: 'Narrator', gender: 'unknown', language: 'Multilingual' },
        { name: 'Personal', gender: 'unknown', language: 'Multilingual' },
      ]);
      expect(other.platforms[0].voices).to.deep.equal([systemVoice]);
      expect(catalog.voices).to.deep.equal([systemVoice]);
    });

    it('skips account discovery without an owned ElevenLabs voice and propagates ownership errors', async () => {
      const list = sinon.stub();
      const service = new VoiceServiceImpl(
        [{ id: 'elevenlabs', listVoices: list, synthesizeSpeech: sinon.stub() }],
        speechProviderFactoryStub,
        voiceRepositoryStub,
      );
      voiceRepositoryStub.getVoicesByUser.resolves([{
        id: 'other', userId: 'other', provider: 'elevenlabs', externalVoiceId: 'sample',
        name: 'Personal', createdAt: new Date(),
      }]);
      expect(await service.listVoices('owner')).to.deep.equal({
        platforms: [{ name: 'elevenlabs', voices: [] }],
      });
      voiceRepositoryStub.getVoicesByUser.rejects(new Error('ownership unavailable'));
      await assert.rejects(service.listVoices('owner'), /ownership unavailable/);
      sinon.assert.notCalled(list);
    });

    it('should filter ElevenLabs voices by user and merge metadata', async () => {
      // Mock ElevenLabs provider
      const elevenLabsService: sinon.SinonStubbedInstance<TextToSpeechProvider> = {
        id: 'elevenlabs',
        listVoices: sinon.stub(),
      } as any;

      const mockElevenLabsVoices: VoicePlatform = {
        name: 'elevenlabs',
        voices: [
          { id: 'id1', name: 'UserVoice1', gender: 'Male', language: 'en-US' },
          { id: 'id2', name: 'OtherVoice', gender: 'Female', language: 'en-GB' },
        ],
      };
      Object.freeze(mockElevenLabsVoices);

      (elevenLabsService.listVoices as sinon.SinonStub).resolves(mockElevenLabsVoices);

      // Add ElevenLabs to the service list
      voiceService = new VoiceServiceImpl(
        [textToSpeechService1, elevenLabsService],
        speechProviderFactoryStub,
        voiceRepositoryStub,
      );

      // Only "id1" belongs to the user
      voiceRepositoryStub.getVoicesByUser.resolves([
        {
          id: 'dbid1',
          userId: 'user1',
          provider: 'elevenlabs',
          externalVoiceId: 'id1',
          name: 'UserVoice1',
          description: 'desc1',
          metadata: { foo: 'bar' },
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);

      textToSpeechService1.listVoices.resolves({
        name: 'azure',
        voices: [{ name: 'Voice1', gender: 'Male', language: 'en-US' }],
      });

      const result: SpeechVoices = await voiceService.listVoices('user1');

      // ElevenLabs voices should be filtered to only the user's voice and merged with metadata
      const elevenLabsPlatform = result.platforms.find((p) => p.name === 'elevenlabs');
      expect(elevenLabsPlatform).to.not.be.undefined;
      expect(elevenLabsPlatform!.voices).to.have.lengthOf(1);
      expect(elevenLabsPlatform!.voices[0]).to.include({
        id: 'id1',
        name: 'UserVoice1',
        gender: 'Male',
        language: 'en-US',
        description: 'desc1',
      });
      expect(elevenLabsPlatform!.voices[0].metadata).to.deep.equal({ foo: 'bar' });
    });
  });

  describe('cloneVoice', () => {
    it('should clone voice using the correct provider and save to repository', async () => {
      const userId = 'user123';
      const description = 'desc';
      const name = 'voiceName';
      const files: VoiceCloneFile[] = [
        {
          originalname: 'file1.wav',
          buffer: Buffer.from('test'),
          mimetype: 'audio/wav',
          size: 1234,
        },
      ];
      const labels = JSON.stringify({ foo: 'bar' });
      const provider = 'testProvider';
      const externalVoiceId = 'ext-voice-1';

      cloningProviderStub.cloneVoice.resolves({ externalVoiceId, provider });
      voiceRepositoryStub.saveVoice.callsFake(async (voice: UserVoice) => voice);

      const result: UserVoice = await voiceService.cloneVoice(
        userId,
        description,
        name,
        files,
        labels,
        provider,
      );

      expect(speechProviderFactoryStub.getCloningProvider.calledOnceWith(provider)).to.equal(true);
      expect(
        cloningProviderStub.cloneVoice.calledOnceWith({
          name,
          files,
          description,
          metadata: labels,
        }),
      ).to.equal(true);

      expect(result).to.include({
        userId,
        provider,
        externalVoiceId,
        name,
        description,
      });
      expect(result.metadata).to.deep.equal({ ...JSON.parse(labels), requiresVerification: false });
      expect(voiceRepositoryStub.saveVoice.calledOnceWith(result)).to.equal(true);
      expect(result.createdAt).to.be.instanceOf(Date);
      expect(result.updatedAt).to.be.instanceOf(Date);
    });

    it('should use default provider if not specified', async () => {
      const userId = 'user123';
      const description = 'desc';
      const name = 'voiceName';
      const files: VoiceCloneFile[] = [
        {
          originalname: 'file1.wav',
          buffer: Buffer.from('test'),
          mimetype: 'audio/wav',
          size: 1234,
        },
      ];
      const labels = JSON.stringify({ foo: 'bar' });
      const defaultProvider = 'elevenlabs';
      const externalVoiceId = 'ext-voice-2';

      cloningProviderStub.cloneVoice.resolves({ externalVoiceId, provider: defaultProvider });
      voiceRepositoryStub.saveVoice.callsFake(async (voice: UserVoice) => voice);

      const result = await voiceService.cloneVoice(userId, description, name, files, labels);

      expect(speechProviderFactoryStub.getCloningProvider.calledOnceWith(defaultProvider)).to.equal(
        true,
      );
      expect(cloningProviderStub.cloneVoice.calledOnce).to.equal(true);
      expect(result.provider).to.equal(defaultProvider);
      expect(result.externalVoiceId).to.equal(externalVoiceId);
      expect(voiceRepositoryStub.saveVoice.calledOnceWith(result)).to.equal(true);
    });
  });
  describe('owned voice lifecycle', () => {
    const owned: UserVoice = {
      id: 'voice',
      userId: 'owner',
      name: 'Personal',
      provider: 'elevenlabs',
      externalVoiceId: 'remote',
      createdAt: new Date(),
    };

    it('lists only the authenticated owner through the repository', async () => {
      voiceRepositoryStub.getVoicesByUser.resolves([owned]);

      const result = await voiceService.listOwnedVoices('owner');

      expect(result).to.deep.equal([owned]);
      sinon.assert.calledOnceWithExactly(voiceRepositoryStub.getVoicesByUser, 'owner');
    });

    it('never contacts the provider when deleting another user voice', async () => {
      voiceRepositoryStub.getVoiceById.resolves(owned);

      try {
        await voiceService.deleteVoice('other', owned.id);
        expect.fail('Expected ownership rejection');
      } catch (error) {
        expect(error).to.have.property('status', 404);
      }

      sinon.assert.notCalled(voiceRepositoryStub.deleteVoice);
      sinon.assert.notCalled(speechProviderFactoryStub.getCloningProvider);
    });

    it('deletes at the provider before removing the owner record', async () => {
      voiceRepositoryStub.getVoiceById.resolves(owned);
      const deletion = sinon.stub<[string], Promise<void>>().resolves();
      cloningProviderStub.deleteVoice = deletion;

      await voiceService.deleteVoice('owner', owned.id);

      sinon.assert.calledOnceWithExactly(deletion, 'remote');
      sinon.assert.calledOnceWithExactly(voiceRepositoryStub.deleteVoice, 'voice');
      sinon.assert.callOrder(deletion, voiceRepositoryStub.deleteVoice);
    });

    it('preserves the owner record if provider deletion fails', async () => {
      voiceRepositoryStub.getVoiceById.resolves(owned);
      cloningProviderStub.deleteVoice = sinon
        .stub<[string], Promise<void>>()
        .rejects(new Error('offline'));

      try {
        await voiceService.deleteVoice('owner', owned.id);
        expect.fail('Expected provider failure');
      } catch (error) {
        expect(error).to.have.property('message', 'offline');
      }

      sinon.assert.notCalled(voiceRepositoryStub.deleteVoice);
    });

    it('rejects a reserved name without querying or contacting the provider', async () => {
      voiceRepositoryStub.reserveVoiceName.resolves(false);

      try {
        await voiceService.cloneVoice('owner', '', 'Personal', []);
        expect.fail('Expected conflict');
      } catch (error) {
        expect(error).to.have.property('status', 409);
      }

      sinon.assert.notCalled(voiceRepositoryStub.getVoiceByNameAndUserId);
      sinon.assert.notCalled(cloningProviderStub.cloneVoice);
      sinon.assert.notCalled(voiceRepositoryStub.releaseVoiceName);
    });

    it('preserves confirmed success when reservation cleanup fails', async () => {
      cloningProviderStub.cloneVoice.resolves({ externalVoiceId: 'created', provider: 'elevenlabs' });
      voiceRepositoryStub.releaseVoiceName.rejects(new Error('cleanup unavailable'));

      const result = await voiceService.cloneVoice('owner', '', 'Personal', []);

      expect(result.externalVoiceId).to.equal('created');
      sinon.assert.calledOnce(voiceRepositoryStub.saveVoice);
      sinon.assert.calledOnce(voiceRepositoryStub.releaseVoiceName);
    });

    it('preserves the provider failure when reservation cleanup also fails', async () => {
      cloningProviderStub.cloneVoice.rejects(new Error('provider unavailable'));
      voiceRepositoryStub.releaseVoiceName.rejects(new Error('cleanup unavailable'));

      try {
        await voiceService.cloneVoice('owner', '', 'Personal', []);
        expect.fail('Expected provider error');
      } catch (error) {
        expect(error).to.have.property('message', 'provider unavailable');
      }

      sinon.assert.calledOnce(voiceRepositoryStub.releaseVoiceName);
      sinon.assert.notCalled(voiceRepositoryStub.saveVoice);
    });

    it('rejects a duplicate name before paid creation', async () => {
      voiceRepositoryStub.getVoiceByNameAndUserId.resolves(owned);

      try {
        await voiceService.cloneVoice('owner', '', 'Personal', []);
        expect.fail('Expected duplicate rejection');
      } catch (error) {
        expect(error).to.have.property('status', 409);
      }

      sinon.assert.notCalled(cloningProviderStub.cloneVoice);
    });

    it('compensates confirmed creation when persistence fails without retrying', async () => {
      cloningProviderStub.cloneVoice.resolves({
        externalVoiceId: 'created',
        provider: 'elevenlabs',
      });
      const deletion = sinon.stub<[string], Promise<void>>().resolves();
      cloningProviderStub.deleteVoice = deletion;
      voiceRepositoryStub.saveVoice.rejects(new Error('database unavailable'));

      try {
        await voiceService.cloneVoice('owner', '', 'New voice', []);
        expect.fail('Expected persistence failure');
      } catch (error) {
        expect(error).to.have.property('message', 'database unavailable');
      }

      sinon.assert.calledOnce(cloningProviderStub.cloneVoice);
      sinon.assert.calledOnceWithExactly(deletion, 'created');
    });
  });
});
