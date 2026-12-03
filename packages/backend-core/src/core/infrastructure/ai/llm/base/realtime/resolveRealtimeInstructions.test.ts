import { expect } from "chai";
import { resolveRealtimeInstructions } from "./resolveRealtimeInstructions.js";

const promptTemplates = {
  defaultSystemMessage: "Bundled system prompt",
  memoryMessagePrefix: "Memory prefix",
  conversationRecapInstructions: "Recap instructions",
} as const;

describe("resolveRealtimeInstructions", () => {
  it("uses explicit nonblank instructions", () => {
    expect(resolveRealtimeInstructions("  Custom instructions  ", promptTemplates))
      .to.equal("Custom instructions");
  });

  it("uses the injected default for missing or blank instructions", () => {
    expect(resolveRealtimeInstructions(undefined, promptTemplates))
      .to.equal("Bundled system prompt");
    expect(resolveRealtimeInstructions("  ", promptTemplates))
      .to.equal("Bundled system prompt");
  });
});
