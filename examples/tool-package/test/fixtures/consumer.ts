import assert from "node:assert/strict";
import { createGaiaBackend, services, type ToolSpec } from "@gaia-framework/backend-core";
import { createTools, createPlugin, type ExampleToolClient } from "@gaia-framework/example-tools";

const client: ExampleToolClient = {
  async getStatus(subject, context) {
    assert.equal(context.userId, "consumer-user");

    return { status: `${subject}: available` };
  },
  sendMessage() {
    return Promise.resolve({ receiptId: "consumer-receipt" });
  },
};
const tools: ToolSpec[] = createTools({ client });
const builder = createGaiaBackend();
const pluginBuilder = createGaiaBackend();

assert.equal(builder.addTools(tools), builder);
assert.equal(pluginBuilder.registerPlugin(createPlugin({ client }), services), pluginBuilder);
assert.throws(() => pluginBuilder.registerPlugin(createPlugin({ client }), services), /already registered/);
assert.deepEqual(
  await tools[0].functions[0].handler({ subject: "inbox" }, "consumer-user"),
  { status: "inbox: available" },
);
