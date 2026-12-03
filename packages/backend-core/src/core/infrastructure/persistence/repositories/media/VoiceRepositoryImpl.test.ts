import { expect } from "chai";
import sinon from "sinon";
import { VoiceRepositoryImpl } from "./VoiceRepositoryImpl.js";
import { VoiceDao } from "../../dao/VoiceDao.js";
import { UserVoice } from "../../../../domain/models/voices/UserVoice.js";
import { KnexVoiceDao } from "../../dao/knex/KnexVoiceDao.js";

describe("VoiceRepositoryImpl", () => {
  let voiceDaoMock: sinon.SinonStubbedInstance<VoiceDao>;
  let repository: VoiceRepositoryImpl;
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    voiceDaoMock = sandbox.createStubInstance(KnexVoiceDao);
    repository = new VoiceRepositoryImpl(voiceDaoMock);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe("saveVoice", () => {
    it("should save a voice and return it", async () => {
      const voice: UserVoice = {
        id: "v1",
        userId: "u1",
        provider: "elevenlabs",
        externalVoiceId: "ext1",
        name: "Test Voice",
        description: "desc",
        metadata: { foo: "bar" },
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      voiceDaoMock.saveVoice.resolves(voice);

      const result = await repository.saveVoice(voice);
      expect(result).to.equal(voice);
      sinon.assert.calledOnceWithExactly(voiceDaoMock.saveVoice, voice);
    });
  });

  describe("getVoiceById", () => {
    it("should get a voice by id", async () => {
      const voice: UserVoice = {
        id: "v2",
        userId: "u2",
        provider: "elevenlabs",
        externalVoiceId: "ext2",
        name: "Voice 2",
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      voiceDaoMock.getVoiceById.resolves(voice);

      const result = await repository.getVoiceById("v2");
      expect(result).to.equal(voice);
      sinon.assert.calledOnceWithExactly(voiceDaoMock.getVoiceById, "v2");
    });
  });

  describe("getVoicesByUser", () => {
    it("should get voices by userId", async () => {
      const voices: UserVoice[] = [
        { id: "v3", userId: "u3", provider: "elevenlabs", externalVoiceId: "ext3", name: "Voice 3", createdAt: new Date(), updatedAt: new Date() }
      ];
      voiceDaoMock.getVoicesByUser.resolves(voices);

      const result = await repository.getVoicesByUser("u3");
      expect(result).to.equal(voices);
      sinon.assert.calledOnceWithExactly(voiceDaoMock.getVoicesByUser, "u3");
    });
  });

  describe("getVoicesByProvider", () => {
    it("should get voices by provider", async () => {
      const voices: UserVoice[] = [
        { id: "v4", userId: "u4", provider: "elevenlabs", externalVoiceId: "ext4", name: "Voice 4", createdAt: new Date(), updatedAt: new Date() }
      ];
      voiceDaoMock.getVoicesByProvider.resolves(voices);

      const result = await repository.getVoicesByProvider("elevenlabs");
      expect(result).to.equal(voices);
      sinon.assert.calledOnceWithExactly(voiceDaoMock.getVoicesByProvider, "elevenlabs");
    });
  });

  describe("getVoiceByExternalId", () => {
    it("should get a voice by external id and provider", async () => {
      const voice: UserVoice = {
        id: "v5",
        userId: "u5",
        provider: "elevenlabs",
        externalVoiceId: "ext5",
        name: "Voice 5",
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      voiceDaoMock.getVoiceByExternalId.resolves(voice);

      const result = await repository.getVoiceByExternalId("elevenlabs", "ext5");
      expect(result).to.equal(voice);
      sinon.assert.calledOnceWithExactly(voiceDaoMock.getVoiceByExternalId, "elevenlabs", "ext5");
    });
  });

  describe("updateVoice", () => {
    it("should update a voice and return updated voice", async () => {
      const updates = { name: "Updated Voice" };
      const updatedVoice: UserVoice = {
        id: "v6",
        userId: "u6",
        provider: "elevenlabs",
        externalVoiceId: "ext6",
        name: "Updated Voice",
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      voiceDaoMock.updateVoice.resolves(updatedVoice);

      const result = await repository.updateVoice("v6", updates);
      expect(result).to.equal(updatedVoice);
      sinon.assert.calledOnceWithExactly(voiceDaoMock.updateVoice, "v6", updates);
    });
  });

  describe("deleteVoice", () => {
    it("should delete a voice by id", async () => {
      voiceDaoMock.deleteVoice.resolves();

      await repository.deleteVoice("v7");
      sinon.assert.calledOnceWithExactly(voiceDaoMock.deleteVoice, "v7");
    });
  });
});