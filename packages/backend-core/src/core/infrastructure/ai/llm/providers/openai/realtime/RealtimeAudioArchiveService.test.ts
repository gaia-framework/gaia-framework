import { expect } from "chai";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sinon from "sinon";
import type { LoggerService } from "../../../../../../domain/ports/services/LoggerService.js";
import { RealtimeAudioArchiveService } from "./RealtimeAudioArchiveService.js";

describe("RealtimeAudioArchiveService", () => {
  let sandbox: sinon.SinonSandbox;
  let logger: sinon.SinonStubbedInstance<LoggerService>;
  let spoolDirectory: string;

  beforeEach(async () => {
    sandbox = sinon.createSandbox();
    logger = { warn: sandbox.stub() } as unknown as sinon.SinonStubbedInstance<LoggerService>;
    spoolDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "gaia-audio-archive-test-"));
  });

  afterEach(async () => {
    sandbox.restore();
    await fs.rm(spoolDirectory, { recursive: true, force: true });
  });

  it("spools ordered PCM chunks and returns one complete WAV for registry storage", async () => {
    const service = new RealtimeAudioArchiveService(logger, true, spoolDirectory);

    service.append("connection-1", "response-1", Buffer.from("first-"));
    service.append("connection-1", "response-1", Buffer.from("second"));
    const outcome = await service.finalize("connection-1", "response-1", "archive-1");

    expect(outcome.status).to.equal("stored");
    if (outcome.status === "stored") {
      expect(outcome.data.subarray(0, 4).toString()).to.equal("RIFF");
      expect(outcome.data.subarray(44).toString()).to.equal("first-second");
      expect(outcome.mimeType).to.equal("audio/wav");
    }
    expect(await fs.readdir(spoolDirectory)).to.deep.equal([]);
  });

  it("cleans pending audio when a connection is aborted", async () => {
    const service = new RealtimeAudioArchiveService(logger, true, spoolDirectory);
    service.append("connection-1", "response-1", Buffer.from("audio"));

    await service.abortConnection("connection-1");

    expect(await fs.readdir(spoolDirectory)).to.deep.equal([]);
  });

  it("releases finalized response state idempotently", async () => {
    const service = new RealtimeAudioArchiveService(logger, true, spoolDirectory);
    service.append("connection-1", "response-1", Buffer.from([1, 2]));

    expect((await service.finalize("connection-1", "response-1", "archive-1")).status).to.equal("stored");
    await service.abortResponse("connection-1", "response-1");
    expect(await service.finalize("connection-1", "response-1", "archive-1")).to.deep.equal({
      status: "unavailable",
      reason: "no_audio",
    });
  });

  it("does not create spool work when archival is disabled", async () => {
    const service = new RealtimeAudioArchiveService(logger, false, spoolDirectory);
    service.append("connection-1", "response-1", Buffer.from("audio"));

    expect(await service.finalize("connection-1", "response-1", "archive-1")).to.deep.equal({
      status: "unavailable",
      reason: "disabled",
    });
    expect(await fs.readdir(spoolDirectory)).to.deep.equal([]);
  });
});
