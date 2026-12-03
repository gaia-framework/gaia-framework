import { inject } from "inversify";
import { GaiaFrameworkClient, type CreateRunParams } from "@gaia-framework/node-sdk";
import { CliMessage } from "../types/types.js";
import TYPES from "../di/types.js";
import { getCliAuthToken } from "./AuthStore.js";

export class ChatService {
  constructor(
    @inject(TYPES.GaiaFrameworkClient) private readonly client: GaiaFrameworkClient,
  ) {}

  async sendMessage(message: CliMessage): Promise<string> {
    const result = await this.client.runs.createAndPollResult(
      this.toRunParams(message),
      undefined,
      { token: await getCliAuthToken() },
    );

    if (result.finalRun.status !== "completed") {
      throw new Error(result.finalRun.errorMessage ?? "GAIA could not complete this response.");
    }

    return (result.result?.message?.content ?? [])
      .filter((content: any) => content.type === "text")
      .map((content: any) => content.text)
      .join("\n");
  }

  async sendMessageStream(message: CliMessage): Promise<void> {
    let responseStarted = false;
    let reasoningStarted = false;
    const result = await this.client.runs.createAndStreamResult(
      this.toRunParams(message),
      {
        onReasoningDelta: async (delta: string) => {
          if (!delta) return;
          if (!reasoningStarted) {
            process.stdout.write("\nReasoning:\n\x1b[3m\x1b[90m");
            reasoningStarted = true;
          }
          process.stdout.write(delta);
        },
        onMessageDelta: async (delta: string) => {
          if (!delta) return;
          if (reasoningStarted) {
            process.stdout.write("\x1b[0m\n\n");
            reasoningStarted = false;
          }
          if (!responseStarted) {
            process.stdout.write("GAIA: ");
            responseStarted = true;
          }
          process.stdout.write(delta);
        },
        onMessageCompleted: async () => {
          if (reasoningStarted) process.stdout.write("\x1b[0m");
          process.stdout.write("\n\n");
          responseStarted = false;
          reasoningStarted = false;
        },
        onToolCall: async (toolName: string) => {
          process.stderr.write(`\nTool call: ${toolName}\n`);
        },
      },
      { token: await getCliAuthToken() },
    );

    if (result.stream.terminalEvent !== "run.completed") {
      const messageText = typeof result.stream.terminalPayload?.error === "string"
        ? result.stream.terminalPayload.error
        : "GAIA could not complete this response.";
      throw new Error(messageText);
    }
  }

  private toRunParams(message: CliMessage): CreateRunParams {
    const conversationId = message.options.conversationId;
    if (!conversationId) throw new Error("A conversation ID is required to run a chat request.");
    return {
      conversationId,
      content: [{ type: "text", text: message.message }],
      model: message.options.model || "openai/gpt-6.2-sol",
    };
  }
}
