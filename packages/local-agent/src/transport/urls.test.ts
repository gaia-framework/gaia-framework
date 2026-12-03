import assert from "node:assert/strict";
import test from "node:test";
import { appendSessionId, buildVerifySessionUrl, deriveLocalAgentWsUrl } from "./urls.js";

test("builds verify session URL from backend API URL", () => {
  assert.equal(
    buildVerifySessionUrl("http://localhost:3001/api/v1/"),
    "http://localhost:3001/api/v1/sessions/local-agent/verify"
  );
});

test("derives local-agent websocket URL from backend API URL", () => {
  assert.equal(
    deriveLocalAgentWsUrl("https://api.example.com/api/v1"),
    "wss://api.example.com/local-agent"
  );
});

test("appends session id to websocket URL", () => {
  assert.equal(
    appendSessionId("ws://localhost:3001/local-agent", "abc"),
    "ws://localhost:3001/local-agent?sessionId=abc"
  );
});
