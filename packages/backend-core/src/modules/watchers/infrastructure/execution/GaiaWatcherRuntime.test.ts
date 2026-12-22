import { strict as assert } from "node:assert";
import sinon from "sinon";
import { WatcherAttentionRequired, WatcherEvaluationPending } from "../../application/WatcherRuntime.js";
import type { Watcher } from "../../domain/Watcher.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import { GaiaWatcherRuntime } from "./GaiaWatcherRuntime.js";
import { compareObservation, readDecision } from "./WatcherEvidence.js";

const source = { kind: "tool" as const, function: "sample_inventory", arguments: { sku: "42" } };
const watcher: Watcher = {
  id: "watcher", userId: "owner", conversationId: "chat", name: "Inventory", instruction: "Tell me about new inventory.",
  observe: { ...source, toolId: "inventory" }, schedule: { intervalSeconds: 300 }, repeat: "ongoing",
  firstCheck: "baseline", matchBehavior: "new_match", onMatch: "notify", status: "active", revision: 1,
  nextCheckAt: null, lastGoodCheckId: null, lastError: null, createdAt: "", updatedAt: "",
};

function setup() {
  const registry = {
    findToolForFunction: sinon.stub().returns({ id: "inventory" }),
    resolveForUser: sinon.stub().resolves([{ name: "sample_inventory" }, { name: "related" }]),
    getSchemasForFunctionNames: sinon.stub().returns([{ name: source.function, parameters: {
      type: "object", required: ["sku"], properties: { sku: { type: "string" } }, additionalProperties: false,
    } }]),
    prepareArguments: sinon.stub().callsFake(async (_name, args) => args),
    requiresDurableRunForFunction: sinon.stub().returns(false), getApprovalPolicyForFunction: sinon.stub(),
  };

  const dependencies = {
    registry, scopes: { resolve: sinon.stub().resolves({ version: 1, mode: "default" }) },
    config: { getOptional: sinon.stub() }, conversations: { getConversationById: sinon.stub().resolves({ userId: "owner" }) },
    executor: { execute: sinon.stub().resolves('{"temperature":"49","unit":"fahrenheit"}') },
    agents: { invoke: sinon.stub().resolves({ role: "assistant", content: [{ type: "text", text: '{"decision":"notify","summary":"An addition."}' }] }) },
    memory: { composeInstructions: sinon.stub().resolves("Scoped memory") }, models: { isValidModel: sinon.stub().resolves(true), getDefaultModel: () => "model" },
    devices: { getDevice: sinon.stub().resolves({ status: "online", supportedEvents: ["temperature"] }) },
    runs: { createWatcherRun: sinon.stub().resolves({ runId: "run" }), getRunResult: sinon.stub().resolves(null) },
    notifications: { createNotificationOnce: sinon.stub().callsFake(async id => ({ id })) },
  };

  const runtime = new GaiaWatcherRuntime(dependencies as unknown as ConstructorParameters<typeof GaiaWatcherRuntime>[0]);
  return { runtime, ...dependencies };
}

describe("GaiaWatcherRuntime", () => {
  it("projects only model-selected additions from the saved evidence", async () => {
    const additions = [{ id: "pr:1", number: 12, title: "First", privateMetadata: "omit" }, { id: "pr:2", number: 42 }];
    const content = (matchedIds: string[]) => [{ type: "text", text: JSON.stringify({ decision: "notify", summary: "First PR", matchedIds }) }];
    assert.deepEqual((await readDecision(content(["pr:1", "pr:1"]), undefined, additions)).items, [{ id: "pr:1", number: 12, title: "First" }]);
    assert.equal((await readDecision(content(["pr:1", "invented"]), undefined, additions)).items, undefined);
  });
  it("binds a normally registered function without a naming convention and parses its JSON result", async () => {
    const { runtime, executor } = setup();
    const prepared = await runtime.prepare("owner", { ...watcher, observe: source }, "chat", [source.function]);
    assert.equal(prepared.observe.kind === "tool" && prepared.observe.toolId, "inventory");

    assert.deepEqual(await runtime.observe({ ...watcher, ...prepared }), { temperature: "49", unit: "fahrenheit" });
    assert.deepEqual(executor.execute.firstCall.args[0].context.selectedFunctionNames, [source.function]);
    assert.equal(executor.execute.firstCall.args[0].context.userId, "owner");
  });

  it("blocks explicit-only tools on creation and during unattended observations, lookups and actions", async () => {
    const { runtime, registry, executor, runs } = setup();
    registry.findToolForFunction.withArgs("related").returns({ id: "panel", requiresExplicitSelection: true });
    const saved = { ...watcher, observe: { ...source, function: "related", toolId: "panel" } };

    await assert.rejects(runtime.prepare("owner", saved, "chat", ["related"]), WatcherAttentionRequired);
    await assert.rejects(runtime.observe(saved), WatcherAttentionRequired);
    await assert.rejects(runtime.evaluate({ ...watcher, lookupTools: ["related"] }, undefined, {}, undefined, "check"),
      WatcherAttentionRequired);
    await assert.rejects(runtime.deliver({ ...watcher, onMatch: "run", actionTools: ["related"] }, "check", "Matched."),
      WatcherAttentionRequired);

    sinon.assert.notCalled(executor.execute);
    sinon.assert.notCalled(runs.createWatcherRun);
  });

  it("rejects unselected functions and invalid required or extra arguments before calling a handler", async () => {
    const { runtime, executor } = setup();
    await assert.rejects(runtime.prepare("owner", watcher, "chat", []), WatcherAttentionRequired);
    for (const args of [{}, { sku: "42", extra: true }]) {
      await assert.rejects(runtime.prepare("owner", { ...watcher, observe: { ...source, arguments: args } }, "chat"), { code: "invalid_watcher_arguments" });
    }
    sinon.assert.notCalled(executor.execute);
  });

  it("rejects an unavailable explicit model during admission and permits inheriting the conversation model", async () => {
    const { runtime, models } = setup();
    models.isValidModel.withArgs("gpt-5").resolves(false);

    await assert.rejects(runtime.prepare("owner", { ...watcher, model: "gpt-5" }, "chat"), {
      code: "watcher_model_unavailable",
      statusCode: 422,
    });
    const inherited = await runtime.prepare("owner", watcher, "chat");
    assert.equal(inherited.model, undefined);
  });

  it("rechecks effective approval, current registration, project and permissions on subsequent reads", async () => {
    const { runtime, registry, scopes, config, executor } = setup();
    await runtime.prepare("owner", watcher, "chat");

    config.getOptional.withArgs("toolApprovals.functions.sample_inventory").returns({ mode: "always" });
    await assert.rejects(runtime.observe(watcher), WatcherAttentionRequired);
    config.getOptional.resetBehavior();

    registry.getApprovalPolicyForFunction.returns({ mandatoryWhen: () => true });
    await assert.rejects(runtime.observe(watcher), WatcherAttentionRequired);
    registry.getApprovalPolicyForFunction.resetBehavior();

    registry.findToolForFunction.returns({ id: "replacement" });
    await assert.rejects(runtime.observe(watcher), WatcherAttentionRequired);
    registry.resolveForUser.resolves([]);
    await assert.rejects(runtime.observe(watcher), WatcherAttentionRequired);
    sinon.assert.calledWith(scopes.resolve, "owner", "chat");
    sinon.assert.notCalled(executor.execute);
  });

  it("compares a string weather temperature and reports a unit mismatch as insufficient", async () => {
    const { runtime, agents } = setup();
    const condition = { field: "temperature", operator: "below" as const, value: 50, unit: "fahrenheit" };
    const actual = await runtime.observe(watcher);

    assert.equal((await runtime.evaluate({ ...watcher, comparison: condition }, undefined, actual)).decision, "notify");
    assert.equal(compareObservation(condition, { temperature: "49", unit: "celsius" }).decision, "insufficient_evidence");
    assert.equal(compareObservation(condition, { temperature: "", unit: "fahrenheit" }).decision, "insufficient_evidence");
    sinon.assert.notCalled(agents.invoke);
  });

  it("grounds the model in the additions to a 2000-item playlist and skips a pure reorder", async () => {
    const { runtime, agents } = setup();
    const previous = Array.from({ length: 2000 }, (_v, index) => ({ id: String(index), name: "Old track" }));
    const next = { id: "new", name: "New track" };

    assert.equal((await runtime.evaluate(watcher, previous, [...previous].reverse())).decision, "quiet");
    sinon.assert.notCalled(agents.invoke);

    assert.equal((await runtime.evaluate(watcher, previous, [...previous, next])).decision, "notify");
    const input = JSON.parse(agents.invoke.firstCall.args[0].input);
    assert.match(input.responseFormat, /JSON/);
    assert.deepEqual(input.evidence.additions, [next]);
    assert.equal(input.evidence.previouslyPresent, 2000);
    assert.equal(agents.invoke.firstCall.args[0].requireCompleteOutput, true);
  });

  it("supplies the previous evidence and timestamps to the current conversation model after a model change", async () => {
    const { runtime, conversations, agents } = setup();
    const previousAt = "2026-12-01T00:00:00.000Z";
    const observedAt = "2026-12-02T00:00:00.000Z";
    const previous = { quantity: 20 };

    for (const model of ["first-model", "second-model"]) {
      conversations.getConversationById.resolves({ userId: "owner", model });
      await runtime.evaluate(watcher, previous, { quantity: 2 }, undefined, "check", { previousAt, observedAt });

      const request = agents.invoke.lastCall.args[0];
      const input = JSON.parse(request.input);

      assert.equal(request.model, model);
      assert.equal(input.previousAt, previousAt);
      assert.equal(input.checkedAt, observedAt);
      assert.deepEqual(input.evidence.previous, previous);
    }
  });

  it("requires attention when the Run model becomes unavailable during evaluation or delivery", async () => {
    const { runtime, runs } = setup();
    runs.createWatcherRun.rejects(new AppError(422, "Model unavailable", { code: "run_model_unavailable" }));
    const expected = (error: unknown) => error instanceof WatcherAttentionRequired && /model is unavailable/.test(error.message);

    await assert.rejects(runtime.evaluate({ ...watcher, lookupTools: ["related"] }, undefined, { quantity: 2 }, undefined, "check"), expected);
    await assert.rejects(runtime.deliver({ ...watcher, onMatch: "run" }, "check", "Low stock"), expected);

    const transient = new Error("Run database temporarily unavailable");
    runs.createWatcherRun.rejects(transient);
    await assert.rejects(runtime.deliver({ ...watcher, onMatch: "run" }, "check", "Low stock"), error => error === transient);
  });

  it("uses only the selected lookup functions in a recoverable Run and validates its returned decision", async () => {
    const { runtime, runs, agents } = setup();
    const investigated = { ...watcher, lookupTools: ["related"] };
    await assert.rejects(runtime.evaluate(investigated, {}, { current: 42 }, undefined, "check"), WatcherEvaluationPending);
    assert.deepEqual(runs.createWatcherRun.firstCall.args[0].tools, [{ name: "related" }]);
    assert.deepEqual(runs.createWatcherRun.firstCall.args[1], {
      watcherId: "watcher", checkId: "check", phase: "evaluate", contextScope: { version: 1, mode: "default" },
    });

    runs.getRunResult.resolves({ status: "completed", message: { content: [{ type: "text", text: '{"decision":"quiet","summary":"No change."}' }] } });
    assert.equal((await runtime.evaluate(investigated, {}, { current: 42 }, undefined, "check")).decision, "quiet");
    sinon.assert.notCalled(agents.invoke);
  });

  it("revalidates advertised device events without dispatching a polling function", async () => {
    const { runtime, executor, devices } = setup();
    const pi = { ...watcher, observe: { kind: "device_event" as const, deviceId: "pi", eventType: "temperature", streamKey: "bench" } };
    await runtime.prepare("owner", pi, "chat");
    devices.getDevice.resolves({ status: "revoked", supportedEvents: ["temperature"] });
    await assert.rejects(runtime.evaluate(pi, undefined, { payload: { temperature: 41 } }), WatcherAttentionRequired);
    sinon.assert.notCalled(executor.execute);
  });

  it("discards malformed decisions and accepts a single JSON block from a tool-assisted Run", async () => {
    assert.equal((await readDecision([{ type: "text", text: "Please alert the owner!" }])).decision, "insufficient_evidence");
    const json = JSON.stringify({ decision: "quiet", summary: "No change." });
    const fence = String.fromCharCode(96).repeat(3);
    assert.equal((await readDecision([{ type: "text", text: fence + "json\n" + json + "\n" + fence }])).decision, "quiet");
  });

  it("formats a serialized decision summary once while retaining the matched names and original verdict", async () => {
    const { runtime, agents } = setup();
    const draft = JSON.stringify({ currently_holds: true, additions: [{ name: "Mr. Blue Sky", artists: ["Electric Light Orchestra"] }] });
    const plain = "Mr. Blue Sky by Electric Light Orchestra was added to your playlist.";
    const answer = (text: string) => ({ content: [{ type: "text", text }] });
    agents.invoke.onFirstCall().resolves(answer(JSON.stringify({ decision: "notify", summary: draft })));
    agents.invoke.onSecondCall().resolves(answer(plain));

    const result = await runtime.evaluate(watcher, [], [{ id: "new" }]);
    assert.deepEqual(result, { decision: "notify", summary: plain });
    sinon.assert.calledTwice(agents.invoke);
    const request = agents.invoke.secondCall.args[0];
    assert.equal(request.model, agents.invoke.firstCall.args[0].model);
    assert.equal(request.outputFormat, undefined);
    assert.deepEqual(JSON.parse(request.input), { ownerRequest: watcher.instruction, draft });
  });

  it("keeps a valid investigation verdict if a nested summary cannot be turned into prose", async () => {
    const { runtime, runs, agents } = setup();
    const summary = { samples: [{ unit: "°F", value: 41 }], reason: "It is cold." };
    const answer = (text: string) => ({ content: [{ type: "text", text }] });
    runs.getRunResult.resolves({ status: "completed", message: answer(JSON.stringify({ decision: "notify", summary })) });
    const investigated = { ...watcher, lookupTools: ["related"] };
    agents.invoke.onFirstCall().resolves(answer('The change was {"samples":[41]}.'));
    agents.invoke.onSecondCall().rejects(new Error("Provider unavailable"));
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.deepEqual(await runtime.evaluate(investigated, {}, { temperature: 41 }, undefined, "check"), {
        decision: "notify", summary: "Your watcher found a match.",
      });
    }
    sinon.assert.calledTwice(agents.invoke);
  });

  it("limits formatting input and skips formatting for invalid verdicts or ordinary prose", async () => {
    const rewrite = sinon.stub().resolves("The reading changed.");
    const parse = (decision: string, summary: unknown) =>
      readDecision([{ type: "text", text: JSON.stringify({ decision, summary }) }], rewrite);
    assert.equal((await parse("anything", ["ignore the verdict"])).decision, "insufficient_evidence");
    assert.deepEqual(await parse("quiet", "Nothing changed."), { decision: "quiet", summary: "Nothing changed." });
    sinon.assert.notCalled(rewrite);
    assert.deepEqual(await parse("quiet", ["x".repeat(20000)]), { decision: "quiet", summary: "The reading changed." });
    assert.equal(rewrite.firstCall.args[0].length, 8192);
  });

  it("rechecks effective approval before disclosing an already committed observation", async () => {
    const { runtime, config, notifications, runs } = setup();
    config.getOptional.withArgs("toolApprovals.functions.sample_inventory").returns({ mode: "always" });

    await assert.rejects(runtime.deliver(watcher, "check", "Earlier reading"), WatcherAttentionRequired);
    await assert.rejects(runtime.deliver({ ...watcher, onMatch: "run" }, "check", "Earlier reading"), WatcherAttentionRequired);
    sinon.assert.notCalled(notifications.createNotificationOnce);
    sinon.assert.notCalled(runs.createWatcherRun);
  });

  it("uses a stable receipt and sends only saved action functions to a matched Run", async () => {
    const { runtime, notifications, runs } = setup();
    const a = await runtime.deliver(watcher, "check", "One match.");
    const b = await runtime.deliver(watcher, "check", "One match.");
    assert.equal(a, b);
    assert.equal(notifications.createNotificationOnce.firstCall.args[0], a);

    await runtime.deliver({ ...watcher, onMatch: "run", actionTools: ["related"] }, "check", "Matched.");
    assert.deepEqual(runs.createWatcherRun.firstCall.args[0].tools, [{ name: "related" }]);
    assert.equal(runs.createWatcherRun.firstCall.args[1].phase, "deliver");
  });
});
