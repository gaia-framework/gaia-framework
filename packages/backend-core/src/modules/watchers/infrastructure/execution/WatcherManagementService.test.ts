import assert from "node:assert/strict";
import sinon from "sinon";
import { PERSONAL_CONTEXT_SCOPE, type ContextScope } from "../../../../core/domain/models/projects/ContextScope.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import { WatcherTool } from "../ai/WatcherTool.js";
import { WatcherDefinitionError } from "../../domain/WatcherDefinitionError.js";
import { ToolExecutionFailure } from "../../../../core/infrastructure/ai/tools/executors/ToolExecutionFailure.js";
import type { WatcherRequest } from "../../application/WatcherManagement.js";
import { WatcherManagementService } from "./WatcherManagementService.js";

function setup() {
  const now = new Date("2026-12-06T17:00:00Z");
  const rule = {
    id: "rule", userId: "owner", name: "Workbench camera", enabled: true,
    createdAt: now, updatedAt: now, admissionVersion: 1, attemptCount: 0, triggerCount: 0,
    rule: { deviceId: "pi", eventType: "motion", cooldownSeconds: 60, failureBackoffSeconds: 60, hourlyAttemptLimit: 10,
      effects: [{ id: "camera", type: "invoke_device_action", action: "camera_capture", required: true, enabled: true }] },
  };

  const scopes = { resolve: sinon.stub().resolves(PERSONAL_CONTEXT_SCOPE) };
  const generic = { create: sinon.stub(), get: sinon.stub().rejects(new Error("Watcher not found")), list: sinon.stub().resolves([]), update: sinon.stub(), resume: sinon.stub() };
  const devices = {
    getDevice: sinon.stub().resolves({ id: "pi", status: "online", supportedEvents: ["motion"] }),
    listEventRules: sinon.stub().resolves([rule]), createEventRule: sinon.stub().resolves(rule),
    updateEventRule: sinon.stub().resolves({ ...rule, enabled: false }), deleteEventRule: sinon.stub().resolves(),
  };

  const rules = {
    findEventWatcherById: sinon.stub(),
    listEventWatcherExecutions: sinon.stub().resolves([{ id: "execution", watcherId: rule.id, createdAt: now, status: "success" }]),
  };
  rules.findEventWatcherById.withArgs("owner", "rule").resolves(rule);
  const config = { getOptionalBoolean: () => true };
  const args = [generic, () => devices, rules, config, scopes, { request: sinon.stub() }] as unknown as ConstructorParameters<typeof WatcherManagementService>;

  return { management: new WatcherManagementService(...args), generic, devices, rules, scopes, config, rule };
}

const native: WatcherRequest = {
  instruction: "Take a picture when the Pi detects motion.",
  name: "Workbench camera",
  observe: {
    kind: "device_rule", deviceId: "pi", eventType: "motion",
    effects: [{ type: "invoke_device_action", action: "camera_capture" }],
  },
};

describe("WatcherManagementService device rules", () => {
  it("delegates creation, list, history, pause and delete to the same native record", async () => {
    const { management, generic, devices, rules } = setup();
    const created = await management.create("owner", native, "chat");
    assert.equal(created.id, "rule");
    assert.equal(created.engine, "device_rule");
    assert.equal(devices.createEventRule.firstCall.args[1].originConversationId, "chat");
    assert.deepEqual((await management.list("owner")).map(item => item.id), ["rule"]);
    assert.equal((await management.history("owner", "rule"))[0].deliveryId, "execution");
    sinon.assert.calledWithExactly(rules.listEventWatcherExecutions, "owner", "rule", undefined);
    assert.equal((await management.getCheck("owner", "rule", "execution")).watcherId, "rule");
    sinon.assert.calledWithExactly(rules.listEventWatcherExecutions, "owner", "rule", "execution");
    await assert.rejects(management.getCheck("owner", "rule", "absent"), /Watcher check not found/);

    assert.equal((await management.pause("owner", "rule")).status, "paused");
    await management.remove("owner", "rule");
    sinon.assert.calledOnceWithExactly(devices.deleteEventRule, "owner", "rule");
    sinon.assert.notCalled(generic.create);
  });

  it("rejects unavailable device events and unsupported native match semantics", async () => {
    const { management, devices } = setup();
    await assert.rejects(management.create("owner", { ...native, repeat: "once" }), /Device rules use/);
    devices.getDevice.resolves({ id: "pi", status: "offline", supportedEvents: ["other"] });
    await assert.rejects(management.create("owner", native), /does not advertise/);
    sinon.assert.notCalled(devices.createEventRule);
  });

  it("looks up a rule under the current owner before returning history or changing it", async () => {
    const { management, devices, rules } = setup();
    await assert.rejects(management.history("other", "rule"), /not found/);
    await assert.rejects(management.pause("other", "rule"), /not found/);
    sinon.assert.notCalled(rules.listEventWatcherExecutions);
    sinon.assert.notCalled(devices.updateEventRule);
  });
});

describe("Model-origin watcher management", () => {
  const project: ContextScope = { version: 1, projectId: "workshop", mode: "project-only" };
  const elsewhere: ContextScope = { version: 1, projectId: "other", mode: "default" };

  function scoped() {
    const fixture = setup();
    const contexts: Record<string, ContextScope> = { chat: project, other: elsewhere, personal: PERSONAL_CONTEXT_SCOPE };
    fixture.scopes.resolve.callsFake(async (_owner, conversationId, captured) => {
      const current = contexts[conversationId] ?? PERSONAL_CONTEXT_SCOPE;
      if (captured && JSON.stringify(captured) !== JSON.stringify(current)) throw new AppError(409, "Scope changed");
      return current;
    });
    return fixture;
  }

  it("confines every model management operation to its scope, keeping HTTP owner-wide", async () => {
    const { management, devices, rules } = scoped();
    const caller = { conversationId: "chat", contextScope: project };
    assert.deepEqual(await management.list("owner", caller), []);
    assert.equal((await management.list("owner")).length, 1);

    for (const action of [
      () => management.get("owner", "rule", caller),
      () => management.history("owner", "rule", caller),
      () => management.update("owner", "rule", { name: "New" }, caller),
      () => management.pause("owner", "rule", caller),
      () => management.resume("owner", "rule", caller),
      () => management.remove("owner", "rule", caller),
    ]) await assert.rejects(action(), /not found/);

    sinon.assert.notCalled(devices.deleteEventRule);
    sinon.assert.notCalled(devices.updateEventRule);
    sinon.assert.notCalled(rules.listEventWatcherExecutions);
    assert.equal((await management.get("owner", "rule", { conversationId: "personal" })).id, "rule");
  });

  it("scopes a native camera rule independently from the rule delivery destination", async () => {
    const { management, devices, rule, rules } = scoped();
    const caller = { conversationId: "chat", contextScope: project };
    const created = { ...rule, managementScope: project };
    devices.createEventRule.resolves(created);
    const result = await management.create("owner", native, "chat", caller);
    assert.deepEqual(result.contextScope, project);
    assert.deepEqual(devices.createEventRule.firstCall.args[2], project);

    rules.findEventWatcherById.withArgs("owner", "rule").resolves(created);
    assert.equal((await management.get("owner", "rule", caller)).id, result.id);
    await assert.rejects(management.get("owner", "rule", { conversationId: "other" }), /not found/);
    await assert.rejects(management.create("owner", native, "personal", caller), /inconsistent/);
  });

  it("binds caller scope and selection for create, update and resume; stale origin snapshots stay hidden", async () => {
    const { management, generic, rules } = scoped();
    rules.findEventWatcherById.resolves(undefined);
    const request: WatcherRequest = {
      observe: { kind: "tool", function: "inventory", arguments: {} },
      instruction: "Monitor inventory",
      schedule: { intervalSeconds: 300 },
    };
    const current = { ...request, id: "stock", userId: "owner", contextScope: project, conversationId: "chat" };
    generic.get.resolves(current);
    generic.create.resolves(current);
    generic.update.resolves(current);
    generic.resume.resolves(current);
    const caller = { conversationId: "chat", contextScope: project, selectedFunctions: ["inventory"] };

    await management.create("owner", request, "chat", caller);
    assert.deepEqual(generic.create.firstCall.args, ["owner", { ...request, contextScope: project }, "chat", ["inventory"]]);
    await management.update("owner", "stock", { name: "SKU" }, caller);
    assert.deepEqual(generic.update.firstCall.args, ["owner", "stock", { name: "SKU" }, ["inventory"]]);
    await management.resume("owner", "stock", caller);
    assert.deepEqual(generic.resume.firstCall.args, ["owner", "stock", ["inventory"]]);

    await management.create("owner", request, "chat", { conversationId: "chat" });
    assert.deepEqual(generic.create.lastCall.args[3], []);
    generic.get.resolves({ ...current, conversationId: "other" });
    await assert.rejects(management.get("owner", "stock", caller), /not found/);
  });

  it("settles definition rejections as correctable without reclassifying uncertain writes", async () => {
    const { management, config } = setup();
    const tool = new WatcherTool(management, config as unknown as ConstructorParameters<typeof WatcherTool>[1]);
    const create = sinon.stub(management, "create");

    const request = {
      instruction: "Watch my playlist",
      schedule: { intervalSeconds: 300 },
      observe: { kind: "tool", function: "get_playlist_items", arguments: { playlistId: "mine" } },
    };
    const call = (args: unknown) => tool.handle("create_watcher", args, "owner", "chat");

    await assert.rejects(call({}), { code: "invalid_watcher_request", retryable: true, outcome: "not_executed" });
    sinon.assert.notCalled(create);

    create.rejects(new WatcherDefinitionError(422, "Omit model to inherit the conversation model.", { code: "watcher_model_unavailable" }));
    await assert.rejects(call({ ...request, model: "gpt-5" }), error =>
      error instanceof ToolExecutionFailure && error.code === "watcher_model_unavailable" && error.retryable
        && error.outcome === "not_executed" && error.publicMessage.includes("inherit"));

    const ambiguous = new AppError(500, "Connection interrupted while saving");
    create.rejects(ambiguous);
    await assert.rejects(call(request), error => error === ambiguous);
  });

  it("supplies a model caller even on classic tool invocations without optional context", async () => {
    const { management, config } = scoped();
    const tool = new WatcherTool(management, config as unknown as ConstructorParameters<typeof WatcherTool>[1]);
    const spy = sinon.stub(management, "list").resolves([]);
    await tool.getFunctionMappings().list_watchers({}, "owner", "chat");
    assert.deepEqual(spy.firstCall.args, ["owner", { conversationId: "chat", contextScope: undefined, selectedFunctions: [] }]);
  });
});
