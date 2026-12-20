import assert from "node:assert/strict";
import sinon from "sinon";
import { NvidiaCatalog } from "./NvidiaCatalog.js";

describe("NvidiaCatalog", () => {
  afterEach(() => sinon.restore());

  it("shares refreshes and exposes supported chat routes with stable IDs", async () => {
    const fetch = sinon.stub(globalThis, "fetch").resolves(Response.json({ data: [
      { id: "mistralai/mistral-large-4-1t-a52b" },
      { id: "mistralai/mistral-large-4-1t-a52b" },
      { id: "vendor/new", model_type: "llm", supports_tools: true, context_window: 32768 },
      { id: "nvidia/nemotron-3.5-embed-1b" },
      { id: "vendor/typo", model_type: "embedding", supports_tools: true },
      { id: "vendor/incomplete" }, null,
    ] }));
    const catalog = new NvidiaCatalog();

    const [models, concurrent] = await Promise.all([catalog.list(), catalog.list()]);

    assert.equal(await catalog.list(), concurrent);
    assert.equal(fetch.callCount, 1);
    assert.equal(models.size, 5);
    assert.equal(models.get("nvidia/vendor/new")?.maxContextLength, 32768);
    assert.deepEqual(models.get("nvidia/vendor/new")?.defaultSettings, { temperature: 0.2 });
    assert.equal(models.get("nvidia/mistralai/mistral-large-4-1t-a52b")?.displayName, "Mistral Large 4");
  });

  it("uses exact model specifications and prefers live context windows", async () => {
    sinon.stub(globalThis, "fetch").resolves(Response.json({ data: [
      { id: "nvidia/nemotron-3.5-lightning-30b-a3b", context_window: 65_536 },
      { id: "minimaxai/minimax-m3.1-flash" },
      { id: "other/minimax-m3.1-flash", model_type: "llm", supports_tools: true },
    ] }));

    const models = await new NvidiaCatalog().list();

    assert.equal(models.get("nvidia/nvidia/nemotron-3.5-bolt-e4b")?.maxContextLength, 65_536);
    assert.equal(models.get("nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b")?.maxContextLength, 262_144);
    assert.equal(models.get("nvidia/nvidia/nemotron-3.5-lightning-30b-a3b")?.maxContextLength, 65_536);
    assert.equal(models.get("nvidia/minimaxai/minimax-m3.1-flash")?.maxContextLength, 262_144);
    assert.equal(models.get("nvidia/other/minimax-m3.1-flash")?.maxContextLength, undefined);
  });

  it("keeps the built-ins on a cold failure and the last good list on a later outage", async () => {
    const clock = sinon.useFakeTimers({ toFake: ["Date"] });
    const fetch = sinon.stub(globalThis, "fetch");
    fetch.onFirstCall().rejects(new Error("unavailable"));
    fetch.onSecondCall().resolves(Response.json({ data: [{ id: "poolside/laguna-xs-2.1" }] }));
    fetch.onThirdCall().resolves(Response.json({ unexpected: [] }));
    fetch.onCall(3).resolves(Response.json({ data: [] }));
    const catalog = new NvidiaCatalog();

    assert.equal((await catalog.list()).size, 3);
    clock.tick(31_000);

    assert.equal((await catalog.list()).size, 4);
    clock.tick(301_000);

    assert.equal((await catalog.list()).size, 4);
    clock.tick(31_000);

    assert.equal((await catalog.list()).size, 3);
    assert.equal(fetch.callCount, 4);
  });
});
