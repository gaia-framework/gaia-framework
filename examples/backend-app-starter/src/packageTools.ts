import { createTools, type ExampleToolClient } from "@gaia-framework/example-tools";

const client: ExampleToolClient = {
  async getStatus(subject, context) {
    context.signal?.throwIfAborted();

    return { status: `${subject}: demonstration service available` };
  },

  async sendMessage(_message, context) {
    context.signal?.throwIfAborted();

    // No message is transmitted. Replace this client with an application-owned adapter.
    return { receiptId: "demo-message-receipt" };
  },
};

export const packageTools = createTools({ client });
