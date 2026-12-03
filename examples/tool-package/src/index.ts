import type {
  FunctionToolSchema,
  PluginObject,
  ToolExecutionContext,
  ToolSpec,
} from "@gaia-framework/backend-core";

export interface RequestContext {
  userId: string;
  conversationId?: string;
  signal?: AbortSignal;
}

export interface Message {
  recipient: string;
  body: string;
}

export interface ExampleToolClient {
  getStatus(subject: string, context: RequestContext): Promise<{ status: string }>;
  sendMessage(message: Message, context: RequestContext): Promise<{ receiptId: string }>;
}

export interface ToolPackageOptions {
  client: ExampleToolClient;
}

const statusSchema = {
  name: "package_demo_get_status",
  description: "Read the demonstration status of a subject.",
  parameters: {
    type: "object",
    properties: { subject: { type: "string", description: "Subject to look up." } },
    required: ["subject"],
    additionalProperties: false,
  },
} satisfies FunctionToolSchema;

const messageSchema = {
  name: "package_demo_send_message",
  description: "Send a demonstration message after explicit approval.",
  parameters: {
    type: "object",
    properties: {
      recipient: { type: "string", description: "Demonstration recipient." },
      body: { type: "string", description: "Message body, preserved as written." },
    },
    required: ["recipient", "body"],
    additionalProperties: false,
  },
} satisfies FunctionToolSchema;

function readArguments(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Tool arguments must be an object.");
  }

  if (Object.keys(value).some(key => !fields.includes(key))) {
    throw new TypeError("Unexpected tool argument.");
  }

  return value as Record<string, unknown>;
}

function readText(args: Record<string, unknown>, field: string, limit: number): string {
  const value = args[field];

  if (!Object.hasOwn(args, field) || typeof value !== "string" || !value.trim() || value.length > limit) {
    throw new TypeError(`Invalid ${field}: provide nonblank text up to ${limit} characters.`);
  }

  return value;
}

function requestContext(
  userId: string,
  conversationId: string | undefined,
  context: ToolExecutionContext | undefined,
): RequestContext {
  context?.abortSignal?.throwIfAborted();

  return { userId, conversationId, signal: context?.abortSignal };
}

export function createTools({ client }: ToolPackageOptions): ToolSpec[] {
  return [{
    id: "package_demo",
    description: "Read demonstration status and send approval-gated demonstration messages.",
    functions: [
      {
        schema: structuredClone(statusSchema),
        handler: async (value: unknown, userId, conversationId, context) => {
          const args = readArguments(value, ["subject"]);
          const subject = readText(args, "subject", 120);

          return client.getStatus(subject, requestContext(userId, conversationId, context));
        },
      },
      {
        schema: structuredClone(messageSchema),
        approval: {
          mode: "always",
          approvalCategory: "external_action",
          summary: "Send this demonstration message",
        },
        argumentDisplay: { fields: { body: { collapsed: true, label: "Message body" } } },
        handler: async (value: unknown, userId, conversationId, context) => {
          const args = readArguments(value, ["recipient", "body"]);
          const message = {
            recipient: readText(args, "recipient", 200),
            body: readText(args, "body", 2000),
          };

          return client.sendMessage(message, requestContext(userId, conversationId, context));
        },
      },
    ],
  }];
}

export function createPlugin(options: ToolPackageOptions): PluginObject {
  return {
    name: "example-tools",
    version: "1.0.0",
    description: "Register the example tool package with the backend builder.",
    register(builder) {
      builder.addTools(createTools(options));
    },
  };
}
