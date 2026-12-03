import test from "node:test";
import assert from "node:assert/strict";
import { checkedLookup, publicAddress, publicEndpointAllowed, scopedFetch, validateEndpoint } from "../egress.js";
import { gatewayRequest } from "../index.js";

test("public network classification excludes reserved and transition networks", () => {
  for (const ip of ["0.0.0.0", "127.0.0.1", "169.254.1.2", "10.1.2.3", "::1", "::ffff:127.0.0.1", "64:ff9b::1", "2002::1", "fd00::1", "2001:db8::1"]) {
    assert.equal(publicAddress(ip), false, ip);
  }
  assert.equal(publicAddress("1.1.1.1"), true);
  assert.equal(publicAddress("2606:4700:4700::1111"), true);
});

test("socket lookup validates the full DNS answer and returns only the inspected addresses", () => {
  const run = (answers, options, check) => {
    let resolutions = 0;
    const lookup = checkedLookup((_, query, cb) => {
      resolutions++;
      assert.equal(query.all, true);
      cb(null, answers);
    });
    lookup("provider.example", options, check);
    assert.equal(resolutions, 1);
  };
  const v4 = { address: "1.1.1.1", family: 4 };
  const v6 = { address: "2606:4700:4700::1111", family: 6 };
  run([v4, { address: "10.0.0.1", family: 4 }], { all: true }, error => assert.ok(error));
  run([v4, v6], { all: true }, (error, addresses) => { assert.ifError(error); assert.deepEqual(addresses, [v4, v6]); });
  run([v4, v6], { family: 6 }, (error, address, family) => { assert.ifError(error); assert.equal(address, v6.address); assert.equal(family, 6); });
});

test("remote connections bind their origin before fetching", async () => {
  for (const input of ["file:///fixture", "http://example.test", "https://user@example.test", "https://[::1]"]) {
    assert.throws(() => validateEndpoint(input));
  }
  const bound = scopedFetch("https://provider.example/mcp");
  await assert.rejects(bound("https://other.example/mcp"), /origin changed/);
});

test("user endpoints follow the deployment policy and always require public HTTPS", () => {
  const endpoint = "https://docs.example/mcp";
  const approved = { mode: "approved-origins", origins: ["https://docs.example"] };
  const any = { mode: "any-public-https", origins: [] };
  assert.equal(publicEndpointAllowed(endpoint, approved), true);
  assert.equal(publicEndpointAllowed("https://docs.example:8443/mcp", approved), false);
  assert.equal(publicEndpointAllowed(endpoint, { ...approved, origins: [] }), false);
  assert.equal(publicEndpointAllowed(endpoint, any), true);
  for (const url of ["http://docs.example", "https://localhost", "https://127.0.0.1", "https://169.254.169.254",
    "https://[::1]", "https://user@docs.example", endpoint + "?secret=1", endpoint + "#fragment", endpoint + "?", endpoint + "#"]) {
    assert.equal(publicEndpointAllowed(url, any), false, url);
  }
});

test("gateway accepts only typed remote tool operations", () => {
  const input = { owner: "fixture-owner", connection: "fixture", custom: true, enabledTools: ["fixture_tool"],
    endpoint: { type: "http", url: "https://example.test" }, operation: { method: "list" } };
  assert.ok(gatewayRequest.safeParse(input).success);
  for (const patch of [{ enabledTools: undefined }, { endpoint: { type: "sse", url: input.endpoint.url } }, { operation: { method: "call", name: "other", arguments: {} } }, { endpoint: { type: "stdio", command: "fixture" } }, { operation: { method: "roots/list" } },
    { operation: { method: "list", command: "fixture" } }, { endpoint: { ...input.endpoint, headers: { Cookie: "fixture" } } }]) {
    assert.equal(gatewayRequest.safeParse({ ...input, ...patch }).success, false);
  }
});
