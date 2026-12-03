import assert from "node:assert/strict";
import test from "node:test";
import { ActionExecutorCore } from "@gaia-framework/action-executor-core";
import { registerLocalAgentActions } from "./registerLocalAgentActions.js";

test("registers local-agent GUI action aliases", () => {
  const core = new ActionExecutorCore();

  registerLocalAgentActions(core);

  const descriptors = core.listActionDescriptors();
  assert.deepEqual(Object.fromEntries(
    descriptors
      .filter(descriptor => descriptor.capability === "gui" && descriptor.action.startsWith("local_agent_"))
      .map(descriptor => [descriptor.action, descriptor.kind]),
  ), {
    local_agent_get_display_info: "sensor",
    local_agent_keypress: "actuator",
    local_agent_mouse_click: "actuator",
    local_agent_mouse_move: "actuator",
    local_agent_take_screenshot: "sensor",
    local_agent_type_text: "actuator",
  });
});
