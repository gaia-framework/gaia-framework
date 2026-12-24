import "reflect-metadata";
import assert from "node:assert/strict";
import sinon from "sinon";
import sharp from "sharp";
import { ConfigService } from "@gaia-framework/config";
import type { LLMResponseOptions } from "../../../../../domain/ports/ai/llm/LLMProvider.js";
import { createRunMediaContextCodec } from "../../context/codecs/RunMediaContextCodecs.js";
import { estimateChatRequestTokens } from "../../context/counting/ChatContextTokenEstimator.js";
import { contextWithoutMedia, hasUncountableContent } from "../../context/counting/UncountableContextContent.js";
import { ZaiService } from "./ZaiService.js";
import { ZaiChatMessageMapper, toZaiMessage, validateZaiImage } from "./ZaiMessages.js";

const id = "zai/glm-5.4";
const options: LLMResponseOptions = {
  userId: "test", model: id, messages: [{ role: "user", content: [{ type: "text", text: "Test" }] }], tools: [],
};

function fixture(enabled = true) {
  const config = sinon.createStubInstance(ConfigService);
  const prefix = "ai.llm.providers.zai";
  config.getOptionalBoolean.withArgs(prefix + ".enabled").returns(enabled);
  config.getOptionalString.withArgs(prefix + ".apiKey").returns("provider-test-key");
  config.getString.withArgs(prefix + ".apiUrl").returns("https://EXAMPLE.org:443/api/paas/v4//");
  config.getNumber.withArgs(prefix + ".requestTimeoutMs").returns(5000);
  config.getNumber.withArgs(prefix + ".maximumRetries").returns(0);
  const toTools = sinon.stub().returns([]);
  return { service: new ZaiService(config, { toTools } as never), toTools, config };
}

describe("Z.ai GLM 5.4", () => {
  afterEach(() => sinon.restore());

  it("only exposes the enabled, qualified model and its supported features", async () => {
    const { service } = fixture(false);
    assert.deepEqual(await service.getModels(), []);
    await assert.rejects(service.getModelInfo(id), { code: "provider_model_unavailable" });
    const enabled = fixture().service;
    const models = await enabled.getModels();
    assert.deepEqual(models.map(entry => entry.id), [id]);
    assert.deepEqual(models[0].supportedReasoningEfforts, ["low", "high", "max"]);
    assert.deepEqual(models[0].inputModalities, ["text", "image", "video"]);
    await assert.rejects(enabled.getModelInfo("zai/glm-5.3"), { code: "provider_model_unavailable" });
  });

  it("checks model settings, structured output and function limits before inference", async () => {
    const { service, toTools } = fixture();
    const model = await service.getModelInfo(id);
    const fetch = sinon.stub(globalThis, "fetch");
    for (const settings of [{ reasoningEffort: "none" }, { reasoningEffort: "medium" }, { maxTokens: 131073 },
      { maxTokens: 0 }, { temperature: 1.01 }, { topP: 0 }, { presencePenalty: 1 }] as const) {
      assert.throws(() => service.validateSettings(model, settings), { code: "provider_request_rejected" });
    }
    service.validateSettings(model, { temperature: 1, topP: 0.95, maxTokens: 131072, reasoningEffort: "max" });
    await assert.rejects(service.validateRequest(model, { ...options, outputSchema: { name: "answer", schema: {} } }),
      { code: "provider_request_rejected" });
    toTools.returns(Array.from({ length: 129 }, () => ({})));
    await assert.rejects(service.complete([], model, options), { code: "provider_request_rejected" });
    sinon.assert.notCalled(fetch);
  });

  it("uses a dedicated endpoint and preserves tool reasoning without forwarding the internal field", async () => {
    const { service } = fixture();
    const model = await service.getModelInfo(id);
    const fetch = sinon.stub(globalThis, "fetch").resolves(Response.json({
      choices: [{ finish_reason: "stop", message: { role: "assistant", content: '{"n":5}', reasoning_content: "checked" } }],
    }));
    const result = await service.complete([{ role: "system", content: [{ type: "text", text: "Only JSON" }] }],
      model, { ...options, settings: { maxTokens: 128, reasoningEffort: "low" }, outputFormat: "json_object" });
    const [url, init] = fetch.firstCall.args;
    assert.equal(String(url), "https://example.org/api/paas/v4/chat/completions");
    assert.equal(init?.redirect, "error");
    assert.deepEqual([...new Headers(init?.headers).keys()].sort(), ["authorization", "content-type"]);
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body.messages, [{ role: "system", content: "Only JSON" }]);
    assert.equal(body.model, "glm-5.4");
    assert.equal(body.max_tokens, 128);
    assert.equal(body.reasoning_effort, "low");
    assert.deepEqual(body.thinking, { type: "enabled", clear_thinking: false });
    assert.deepEqual(body.response_format, { type: "json_object" });
    assert.equal(body.tools, undefined);
    assert.deepEqual(toZaiMessage(result.choices[0].message), {
      role: "assistant", content: '{"n":5}', reasoning_content: "checked",
    });
  });

  it("streams tool arguments with the native flag and rejects invalid JSON", async () => {
    const { service } = fixture();
    const model = await service.getModelInfo(id);
    const chunk = { choices: [{ index: 0, finish_reason: "stop", delta: { content: "no" } }] };
    const fetch = sinon.stub(globalThis, "fetch").resolves(
      new Response("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } }));
    const stream = await service.stream([], model, { ...options, outputFormat: "json_object" });
    await assert.rejects(async () => {
      for await (const chunk of stream) assert(chunk.choices.length);
    }, { name: "LLMResponseIncompleteError" });
    const body = JSON.parse(String(fetch.firstCall.args[1]?.body));
    assert.equal(body.tool_stream, true);
    assert.equal(body.stream_options, undefined);
    assert.equal(body.reasoning_effort, "max");
  });

  it("keeps video bytes out of text counting and reopens an archived clip in the original format", () => {
    const url = "data:video/mp4;base64,AQID";
    const part = { type: "video_url", video_url: { url } };
    const items = [{ role: "user", content: [part] }];
    assert(hasUncountableContent(items));
    assert.throws(() => estimateChatRequestTokens(items), { reason: "unsupported" });
    assert(!JSON.stringify(contextWithoutMedia(items)).includes(url));
    const codec = createRunMediaContextCodec("chat");
    const [media] = codec.inspect(items);
    assert.deepEqual(media.content, { type: "video", url });
    assert(!JSON.stringify(media.template).includes(url));
    const archived = codec.replace(items, new Map([[media.path, "clip-one"]]));
    assert(!JSON.stringify(archived).includes(url));
    assert(JSON.stringify(archived).includes("clip-one"));
    const reopened = codec.reopen(media.template, media.content, "clip-one");
    assert(JSON.stringify(reopened).includes(JSON.stringify(part)));
  });

  it("passes resolved images and MP4s in order without sending storage identifiers", async () => {
    const url = "https://example.org/photo.jpg";
    const part = { type: "text" as const, text: "Compare" };
    const mapper = new ZaiChatMessageMapper();
    const video = "data:video/mp4;base64,AQID";
    assert.deepEqual(mapper.convertFromMessage({ role: "user", content: [
      { type: "video", url: new Uint8Array([1, 2, 3]), mediaId: "private" }, part,
      { type: "image", url }, { type: "video", url: video },
    ] }), { role: "user", content: [{ type: "video_url", video_url: { url: video } }, part,
      { type: "image_url", image_url: { url } }, { type: "video_url", video_url: { url: video } }] });
    assert.throws(() => mapper.convertFromMessage({ role: "user", content: [{ type: "video", mediaId: "unresolved" }] }), { code: "unsupported_media_input" });
    await validateZaiImage(url);
    const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: "blue" } }).png().toBuffer();
    await validateZaiImage(png.toString("base64"));
    await assert.rejects(validateZaiImage("data:image/gif;base64,AA=="), { code: "unsupported_media_input" });
    await assert.rejects(validateZaiImage("invalid"), { code: "unsupported_media_input" });
    await assert.rejects(validateZaiImage("A".repeat(7 * 1024 * 1024)), { code: "media_input_too_large" });
  });
});
