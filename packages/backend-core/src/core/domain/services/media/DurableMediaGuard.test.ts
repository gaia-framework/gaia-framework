import { expect } from "chai";
import { ContentMediaStorageError } from "../../errors/ContentMediaStorageError.js";
import { assertNoResolvedMediaForPersistence } from "./DurableMediaGuard.js";

describe("assertNoResolvedMediaForPersistence", () => {
  it("rejects resolved top-level and nested provider media", () => {
    expect(() => assertNoResolvedMediaForPersistence({
      content: [{ type: "image", url: "https://signed.example/image" }],
    })).to.throw(ContentMediaStorageError);
    expect(() => assertNoResolvedMediaForPersistence({
      content: [{
        type: "file",
        mediaId: "11111111-1111-4111-8111-111111111111",
        url: "https://signed.example/archive.zip",
        fileName: "archive.zip",
        mimeType: "application/zip",
        fileSize: 128,
      }],
    })).to.throw(ContentMediaStorageError);
    expect(() => assertNoResolvedMediaForPersistence({
      result: { type: "input_image", image_url: "data:image/png;base64,aGVsbG8=" },
    })).to.throw(ContentMediaStorageError);
  });

  it("rejects inline audio and timestamped provider read results", () => {
    for (const output of [
      { type: "input_audio", audio_url: "data:audio/wav;base64,aGVsbG8=" },
      { frames: [{ timestamp_seconds: 0, image_url: "data:image/jpeg;base64,aGVsbG8=" }] },
      { audio: { start_seconds: 1, audio_url: "data:audio/wav;base64,aGVsbG8=" } },
    ]) {
      expect(() => assertNoResolvedMediaForPersistence({ output })).to.throw(ContentMediaStorageError);
    }
  });

  it("accepts stable media IDs and media-looking ordinary text", () => {
    expect(() => assertNoResolvedMediaForPersistence({
      content: [
        { type: "text", text: "data:image/png;base64,this-is-ordinary-text" },
        { type: "image", mediaId: "11111111-1111-4111-8111-111111111111" },
        { type: "file", mediaId: "22222222-2222-4222-8222-222222222222" },
      ],
    })).not.to.throw();
  });
});
