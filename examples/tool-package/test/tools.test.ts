import assert from "node:assert/strict";
import { test } from "node:test";
import { createTools, createPlugin, type ExampleToolClient } from "../dist/index.js";

function fixture(clientOverrides: Partial<ExampleToolClient> = {}) {
  const calls: unknown[] = [];
  const client: ExampleToolClient = {
    async getStatus(subject, context) {
      calls.push({ subject, context });

      return { status: "available" };
    },
    async sendMessage(message, context) {
      calls.push({ message, context });

      return { receiptId: "receipt-1" };
    },
    ...clientOverrides,
  };
  const [tool] = createTools({ client });

  return { client, tool, calls };
}

test("forwards validated inputs and trusted execution context without changing message text", async () => {
  const { tool, calls } = fixture();
  const controller = new AbortController();
  const context = { userId: "user-1", abortSignal: controller.signal };

  assert.deepEqual(
    await tool.functions[0].handler({ subject: "inbox" }, "user-1", "conversation-1", context),
    { status: "available" },
  );
  assert.deepEqual(
    await tool.functions[1].handler(
      { recipient: "demo", body: "  Hello\nworld!  " },
      "user-1",
      "conversation-1",
      context,
    ),
    { receiptId: "receipt-1" },
  );
  assert.deepEqual(calls, [
    {
      subject: "inbox",
      context: { userId: "user-1", conversationId: "conversation-1", signal: controller.signal },
    },
    {
      message: { recipient: "demo", body: "  Hello\nworld!  " },
      context: { userId: "user-1", conversationId: "conversation-1", signal: controller.signal },
    },
  ]);
});

test("rejects invalid, oversized and authority-bearing arguments before invoking the client", async () => {
  const { tool, calls } = fixture();

  const invalidStatusArguments = [
    null, [], {},
    { subject: " " },
    { subject: 1 },
    { subject: "x".repeat(121) },
    { subject: "inbox", userId: "other-user" },
    Object.create({ subject: "inherited" }),
  ];

  for (const args of invalidStatusArguments) {
    await assert.rejects(() => tool.functions[0].handler(args, "user-1"), TypeError);
  }

  const invalidMessageArguments = [
    { recipient: "demo" },
    { recipient: "", body: "hello" },
    { recipient: "x".repeat(201), body: "hello" },
    { recipient: "demo", body: "x".repeat(2001) },
  ];

  for (const args of invalidMessageArguments) {
    await assert.rejects(() => tool.functions[1].handler(args, "user-1"), TypeError);
  }

  assert.equal(calls.length, 0);
});

test("does not start client work after cancellation", async () => {
  const { tool, calls } = fixture();
  const controller = new AbortController();
  controller.abort();
  const context = { userId: "user-1", abortSignal: controller.signal };

  await assert.rejects(
    async () => tool.functions[0].handler({ subject: "inbox" }, "user-1", undefined, context),
    { name: "AbortError" },
  );
  assert.equal(calls.length, 0);
});

test("passes in-flight cancellation through to the client without retrying", async () => {
  let attempts = 0;
  const controller = new AbortController();
  const context = { userId: "user-1", abortSignal: controller.signal };
  const { tool } = fixture({
    getStatus: async (_subject, context) => {
      attempts++;

      return new Promise((_resolve, reject) => {
        context.signal!.addEventListener("abort", () => reject(context.signal!.reason), { once: true });
      });
    },
  });
  const pending = Promise.resolve(
    tool.functions[0].handler({ subject: "inbox" }, "user-1", undefined, context),
  );
  const rejected = assert.rejects(pending, { name: "AbortError" });
  controller.abort();

  await rejected;
  assert.equal(attempts, 1);
});

test("propagates client failures without retrying an uncertain side effect", async () => {
  const failure = new Error("Remote response lost");
  let attempts = 0;
  const { tool } = fixture({
    async sendMessage() {
      attempts++;
      throw failure;
    },
  });

  await assert.rejects(
    async () => tool.functions[1].handler({ recipient: "demo", body: "hello" }, "user-1"),
    error => error === failure,
  );
  assert.equal(attempts, 1);
});

test("isolates clients and schemas between factory calls and declares approval metadata", async () => {
  const first = fixture();
  const second = fixture();
  first.tool.functions[0].schema.name = "changed_by_consumer";

  await second.tool.functions[0].handler({ subject: "inbox" }, "user-2");

  assert.equal(second.tool.functions[0].schema.name, "package_demo_get_status");
  assert.equal(first.calls.length, 0);
  assert.equal(second.calls.length, 1);
  assert.equal(second.tool.isEnabled, undefined);
  assert.equal(second.tool.functions[1].approval?.mode, "always");
  assert.equal(second.tool.functions[1].approval?.approvalCategory, "external_action");
  assert.deepEqual(second.tool.functions[1].argumentDisplay?.fields?.body, { collapsed: true, label: "Message body" });
  assert.equal(createPlugin({ client: first.client }).name, "example-tools");
});
