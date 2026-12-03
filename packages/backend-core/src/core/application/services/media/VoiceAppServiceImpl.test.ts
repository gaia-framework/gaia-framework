import { expect } from "chai";
import sinon from "sinon";
import { VoiceAppServiceImpl } from "./VoiceAppServiceImpl.js";
import { SpeechVoiceMapper } from "../../mappers/speech/SpeechVoiceMapper.js";
import { VoiceService } from "../../../domain/services/index.js";
import VoiceServiceImpl from "../../../domain/services/media/VoiceServiceImpl.js";
import { SpeechVoicesDto } from "../../dtos/speech/index.js";

describe("VoiceAppServiceImpl", () => {
  let voiceServiceStub: sinon.SinonStubbedInstance<VoiceService>;
  let service: VoiceAppServiceImpl;

  beforeEach(() => {
    voiceServiceStub = sinon.createStubInstance(VoiceServiceImpl);
    service = new VoiceAppServiceImpl(voiceServiceStub);
  });

  afterEach(() => {
    sinon.restore();
  });

  describe("list", () => {
    it("should list voices and map to SpeechVoicesDto", async () => {
      const voices = [
        { name: "Alice", gender: "female", language: "en" },
        { name: "Bob", gender: "male", language: "en" },
      ];
      const platforms = { platforms: [{ name: "testPlatform", voices }] };
      voiceServiceStub.listVoices.resolves(platforms);

      const mapperSpy = sinon.spy(SpeechVoiceMapper, "toSpeechVoicesDto");
      const result = await service.list("user1");

      expect(voiceServiceStub.listVoices.calledOnce).to.equal(true);
      expect(mapperSpy.calledOnceWith(platforms)).to.equal(true);
      expect(result).to.deep.equal(SpeechVoiceMapper.toSpeechVoicesDto(platforms));
      mapperSpy.restore();
    });

    it("should not expose internal id in SpeechVoiceDto", async () => {
      const voices = [
        { id: "internal-id-123", name: "Alice", gender: "female", language: "en" },
        { id: "internal-id-456", name: "Bob", gender: "male", language: "en" },
      ];
      const platforms = { platforms: [{ name: "testPlatform", voices }] };
      voiceServiceStub.listVoices.resolves(platforms);

      const result: SpeechVoicesDto = await service.list("user1");

      // Verify the returned DTOs do not have the 'id' property
      result.platforms.forEach(platform => {
        platform.voices.forEach(voice => {
          expect(voice).to.not.have.property("id");
        });
      });
    });
  });

  describe("cloneVoice", () => {
    it("should delegate to voiceService.cloneVoice and return the result", async () => {
      const userId = "user123";
      const description = "desc";
      const name = "voiceName";
      const files = [
        {
          originalname: "file1.wav",
          buffer: Buffer.from("test"),
          mimetype: "audio/wav",
          size: 1234,
        },
      ];
      const labels = JSON.stringify({ foo: "bar" });
      const provider = "testProvider";
      const userVoice = {
        id: "voice-id-1",
        userId,
        provider,
        externalVoiceId: "ext-voice-1",
        name,
        description,
        labels: JSON.parse(labels),
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      voiceServiceStub.cloneVoice.resolves(userVoice);

      const result = await service.cloneVoice(userId, description, name, files, labels, provider);

      expect(voiceServiceStub.cloneVoice.calledOnceWith(userId, description, name, files, labels, provider)).to.equal(true);
      expect(result).to.equal(userVoice);
    });
  });
});