import { expect } from 'chai';
import sinon from 'sinon';
import nodeMocksHttp, { MockRequest, MockResponse } from 'node-mocks-http';
import { VoiceController } from './VoiceController.js';
import { LoggerService } from '../../../../../domain/ports/services/LoggerService.js';
import { VoiceAppService } from '../../../../../application/services/media/VoiceAppService.js';
import { WinstonLoggerService } from '../../../../services/logging/WinstonLoggerService.js';
import { SpeechVoices } from '../../../../../domain/models/speech/SpeechVoices.js';
import { VoiceAppServiceImpl } from '../../../../../application/services/media/VoiceAppServiceImpl.js';
import { VoiceCloneFile } from '../../../../../domain/models/speech/VoiceCloneFile.js';
import { ConfigService } from '@gaia-framework/config';

describe('VoiceController', () => {
  let sandbox: sinon.SinonSandbox;
  let loggerServiceStub: sinon.SinonStubbedInstance<LoggerService>;
  let voiceAppServiceStub: sinon.SinonStubbedInstance<VoiceAppService>;
  let configServiceStub: sinon.SinonStubbedInstance<ConfigService>;

  let controller: VoiceController;
  let req: MockRequest<any>;
  let res: MockResponse<any>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    loggerServiceStub = sandbox.createStubInstance<LoggerService>(WinstonLoggerService);
    voiceAppServiceStub = sandbox.createStubInstance<VoiceAppService>(VoiceAppServiceImpl);
    configServiceStub = sandbox.createStubInstance<ConfigService>(ConfigService);

    controller = new VoiceController(voiceAppServiceStub, loggerServiceStub, configServiceStub);

    req = nodeMocksHttp.createRequest();
    res = nodeMocksHttp.createResponse();
    sinon.stub(res, 'status').callsFake(function (code) {
      res.statusCode = code;
      return res;
    });
    sinon.stub(res, 'json').callsFake(function (payload) {
      res._getJSON = payload;
      return res;
    });
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe('list', () => {
    it('should return 200 and voices list', async () => {
      req.userId = 'user1';

      const voices: SpeechVoices = {
        platforms: [
          {
            name: 'platform1',
            voices: [
              { name: 'voice1', gender: 'male', language: 'en' },
              { name: 'voice2', gender: 'female', language: 'fr' },
            ],
          },
        ],
      };
      voiceAppServiceStub.list.resolves(voices);

      await controller.list(req, res);

      expect(res.statusCode).to.equal(200);
      expect(res._getJSON).to.deep.equal(voices);
    });

    it('should handle errors and log them', async () => {
      req.userId = 'user1';

      voiceAppServiceStub.list.rejects(new Error('fail'));
      await controller.list(req, res);

      expect(loggerServiceStub.error.calledWithMatch('Error listing voices.')).to.equal(true);
      expect(res.statusCode).to.equal(500);
      expect(res._getJSON.error).to.match(/Could not load speech voices/);
    });
  });

  describe('cloneVoice', () => {
    it('should return 200 when voice is cloned successfully', async () => {
      configServiceStub.getBoolean.returns(true); // Enable cloning

      req.body = {
        userId: 'user123',
        description: 'desc',
        name: 'voiceName',
        labels: JSON.stringify({ foo: 'bar' }),
        provider: 'providerA',
      };
      req.userId = 'user123';

      const files: VoiceCloneFile[] = [
        {
          originalname: 'file1.wav',
          buffer: Buffer.from('test1'),
          mimetype: 'audio/wav',
          size: 1234,
        },
        {
          originalname: 'file2.wav',
          buffer: Buffer.from('test2'),
          mimetype: 'audio/wav',
          size: 5678,
        },
      ];
      req.files = files;

      const userVoice = {
        id: 'voice-id-1',
        userId: 'user123',
        provider: 'providerA',
        externalVoiceId: 'ext-voice-1',
        name: 'voiceName',
        description: 'desc',
        metadata: { foo: 'bar', userId: 'user123' },
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      voiceAppServiceStub.cloneVoice.resolves(userVoice);

      await controller.cloneVoice(req, res);

      expect(
        voiceAppServiceStub.cloneVoice.calledOnceWith(
          'user123',
          'desc',
          'voiceName',
          files,
          JSON.stringify({ foo: 'bar', userId: 'user123' }),
          'providerA',
        ),
      ).to.equal(true);
      expect(res.statusCode).to.equal(200);
      expect(res._getJSON).to.deep.equal(userVoice);
    });

    it('should return 400 if validation fails', async () => {
      configServiceStub.getBoolean.returns(true); // Enable cloning

      req.body = {}; // missing required fields
      req.files = [];
      req.userId = 'user123';
      await controller.cloneVoice(req, res);

      expect(res.statusCode).to.equal(400);
      expect(res._getJSON.error).to.be.a('string');
    });

    it('should handle errors and log them', async () => {
      configServiceStub.getBoolean.returns(true); // Enable cloning

      req.body = {
        description: 'desc',
        name: 'voiceName',
        labels: JSON.stringify({ foo: 'bar' }),
        provider: 'providerA',
      };
      req.files = [
        {
          originalname: 'file1.wav',
          buffer: Buffer.from('test1'),
          mimetype: 'audio/wav',
          size: 1234,
        },
      ];
      req.userId = 'user123';
      voiceAppServiceStub.cloneVoice.rejects(new Error('fail'));

      await controller.cloneVoice(req, res);

      expect(
        loggerServiceStub.error.calledWithMatch('Voice management operation failed.'),
      ).to.equal(true);
      expect(res.statusCode).to.equal(500);
    });

    it('should return 503 if voice cloning is disabled in config', async () => {
      configServiceStub.getBoolean.returns(false); // Disable cloning

      req.body = {
        userId: 'user123',
        description: 'desc',
        name: 'voiceName',
        labels: JSON.stringify({ foo: 'bar' }),
        provider: 'providerA',
      };
      req.userId = 'user123';
      req.files = [];

      await controller.cloneVoice(req, res);

      expect(res.statusCode).to.equal(503);
      expect(res._getJSON.error).to.match(/Voice cloning is disabled/);
      expect(voiceAppServiceStub.cloneVoice.called).to.equal(false);
    });
  });
});
