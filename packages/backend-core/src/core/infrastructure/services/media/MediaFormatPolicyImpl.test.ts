import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as chai from "chai";
import chaiAsPromised from "chai-as-promised";
import { MediaFormatPolicyImpl } from "./MediaFormatPolicyImpl.js";

chai.use(chaiAsPromised);
const { expect } = chai;

describe("MediaFormatPolicyImpl", () => {
  const policy = new MediaFormatPolicyImpl();
  const binaryCases = [
    ["image", "image/jpeg", "ffd8ffe000104a464946000101", "image/jpeg"],
    ["image", "image/png", "89504e470d0a1a0a0000000d49484452", "image/png"],
    ["image", "image/gif", "47494638396101000100800000", "image/gif"],
    ["image", "image/webp", "52494646200000005745425056503820", "image/webp"],
    ["image", "image/avif", "00000018667479706176696600000000617669666d696631", "image/avif"],
    ["audio", "audio/wav", "524946462400000057415645666d7420", "audio/wav"],
    ["audio", "audio/aac", "fff15080001ffc", "audio/aac"],
    ["audio", "audio/mp4", "00000018667479704d344120000000004d3441206d703432", "audio/mp4"],
    ["video", "video/mp4", "000000186674797069736f6d0000020069736f6d69736f32", "video/mp4"],
    ["video", "video/webm", "1a45dfa39f4286810142f7810142f2810442f381084282847765626d", "video/webm"],
    ["video", "video/quicktime", "0000001466747970717420200000000071742020", "video/quicktime"],
    ["document", "application/pdf", "255044462d312e370a", "application/pdf"],
  ] as const;

  for (const [type, declaredMimeType, signature, expectedMimeType] of binaryCases) {
    it(`accepts ${declaredMimeType} when its signature matches`, async () => {
      const result = await policy.validate(type, declaredMimeType, Buffer.from(signature, "hex"));
      expect(result.mimeType).to.equal(expectedMimeType);
    });
  }

  it("accepts MP3 frame and Ogg Opus signatures", async () => {
    const mp3 = Buffer.concat([Buffer.from("fffb9064", "hex"), Buffer.alloc(5_000)]);
    expect((await policy.validate("audio", "audio/mpeg", mp3)).mimeType).to.equal("audio/mpeg");

    const ogg = Buffer.concat([
      Buffer.from("4f67675300020000000000000000000000000000000000000000000113", "hex"),
      Buffer.from("OpusHead\x01\x01\x00\x00\x80\xbb\x00\x00\x00\x00\x00", "binary"),
    ]);
    expect((await policy.validate("audio", "audio/ogg", ogg)).mimeType).to.equal("audio/ogg");
  });

  it("distinguishes audio-only WebM and MP4 recordings from mislabeled video", async function() {
    this.timeout(30_000);
    const run = promisify(execFile);
    const ffmpeg = process.env.FFMPEG_PATH ?? "ffmpeg";
    const options = { timeout: 5000, windowsHide: true, encoding: "buffer" as const };
    try {
      await run(ffmpeg, ["-version"], options);
      await run(process.env.FFPROBE_PATH ?? "ffprobe", ["-version"], options);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return this.skip();

      throw error;
    }

    const audio = ["-f", "lavfi", "-i", "sine=duration=0.2"];
    for (const [format, encoder] of [
      ["webm", ["-c:a", "libopus"]],
      ["mp4", ["-c:a", "aac", "-movflags", "frag_keyframe+empty_moov"]],
    ] as const) {
      const { stdout } = await run(ffmpeg, ["-v", "error", ...audio, ...encoder, "-f", format, "pipe:1"], options);
      const mime = `audio/${format}`;
      expect((await policy.validate("audio", mime, stdout)).mimeType).to.equal(mime);
    }

    const video = await run(ffmpeg, [
      "-v", "error", ...audio, "-f", "lavfi", "-i", "color=size=16x16:duration=0.2",
      "-c:v", "libvpx", "-c:a", "libopus", "-f", "webm", "pipe:1",
    ], options);
    await expect(policy.validate("audio", "audio/webm", video.stdout)).to.be.rejectedWith("only audio tracks");
  });

  for (const mimeType of ["text/plain", "text/markdown"]) {
    it(`accepts safe UTF-8 ${mimeType}`, async () => {
      const result = await policy.validate("document", mimeType, Buffer.from("A safe GAIA document."));
      expect(result.mimeType).to.equal(mimeType);
    });
  }

  for (const [mimeType, content] of [
    ["text/html", "<!doctype html><script>alert(1)</script>"],
    ["image/svg+xml", "<svg onload=alert(1)></svg>"],
    ["application/xml", "<?xml version=\"1.0\"?><root />"],
    ["text/plain", "<script>alert(1)</script>"],
  ] as const) {
    it(`rejects active content declared as ${mimeType}`, async () => {
      await expect(policy.validate("document", mimeType, Buffer.from(content)))
        .to.be.rejected;
    });
  }

  it("rejects a declared type that does not match the signature", async () => {
    await expect(policy.validate(
      "image",
      "image/png",
      Buffer.from("ffd8ffe000104a464946000101", "hex"),
    )).to.be.rejectedWith("does not match");
  });

  it("rejects malformed text and unknown binary content", async () => {
    await expect(policy.validate("document", "text/plain", Buffer.from([0xff, 0xfe])))
      .to.be.rejected;
    await expect(policy.validate("image", "image/png", Buffer.from("not-an-image")))
      .to.be.rejectedWith("media format");
  });
});
