import { expect } from "chai";
import {
  EXTERNAL_SOURCE_TO_WEBSOCKET_BOT_PLATFORM,
  resolveWebSocketBotPlatform,
  supportsExternalSourceWebSocketRouting,
} from "./WebSocketBotPlatformResolver.js";

describe("WebSocketBotPlatformResolver", () => {
  it("maps supported external sources to websocket bot platforms", () => {
    expect(EXTERNAL_SOURCE_TO_WEBSOCKET_BOT_PLATFORM).to.deep.equal({
      discord: "discord_bot",
      slack: "slack_bot",
      telegram: "telegram_bot",
    });
    expect(resolveWebSocketBotPlatform("discord")).to.equal("discord_bot");
    expect(resolveWebSocketBotPlatform("slack")).to.equal("slack_bot");
    expect(resolveWebSocketBotPlatform("telegram")).to.equal("telegram_bot");
  });

  it("returns null for unsupported external sources", () => {
    expect(resolveWebSocketBotPlatform("email")).to.be.null;
    expect(resolveWebSocketBotPlatform("scheduled_task")).to.be.null;
  });

  it("exposes whether an external source supports websocket bot routing", () => {
    expect(supportsExternalSourceWebSocketRouting("discord")).to.equal(true);
    expect(supportsExternalSourceWebSocketRouting("scheduled_task")).to.equal(false);
  });
});