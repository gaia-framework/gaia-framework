import { expect } from "chai";
import { getWebSocketQueryParam, parseWebSocketRequestUrl } from "./WebSocketRequestUrl.js";

describe("WebSocketRequestUrl", () => {
  it("parses relative WebSocket request targets", () => {
    const requestUrl = parseWebSocketRequestUrl(
      "/realtime/translations?platform=openai&conversationId=conversation-1",
    );

    expect(requestUrl?.pathname).to.equal("/realtime/translations");
    expect(getWebSocketQueryParam(requestUrl, "platform")).to.equal("openai");
    expect(getWebSocketQueryParam(requestUrl, "conversationId")).to.equal("conversation-1");
  });

  it("uses WHATWG query decoding", () => {
    const requestUrl = parseWebSocketRequestUrl("/session?sessionId=hello+world%2Fone");

    expect(getWebSocketQueryParam(requestUrl, "sessionId")).to.equal("hello world/one");
  });

  it("returns the first repeated query value", () => {
    const requestUrl = parseWebSocketRequestUrl("/runner?runId=first&runId=second");

    expect(getWebSocketQueryParam(requestUrl, "runId")).to.equal("first");
  });

  it("returns undefined for missing or malformed request targets", () => {
    expect(parseWebSocketRequestUrl(undefined)).to.be.undefined;
    expect(parseWebSocketRequestUrl("http://[invalid")).to.be.undefined;
    expect(getWebSocketQueryParam(undefined, "token")).to.be.undefined;
  });
});
