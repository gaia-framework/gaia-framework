import assert from "node:assert/strict";
import { it as test } from "mocha";
import { normalizeHttpBaseUrl, pathSegment, requestUrl, } from "../../acceptance/kubernetes/support/acceptanceHttp.ts";
test("normalizes an HTTP origin without accepting URL-controlled paths", () => {
    assert.equal(normalizeHttpBaseUrl("https://gaia.example.test/", "GAIA_URL"), "https://gaia.example.test");
    assert.throws(() => normalizeHttpBaseUrl("https://gaia.example.test/api", "GAIA_URL"), /origin/);
    assert.throws(() => normalizeHttpBaseUrl("file:///tmp/gaia", "GAIA_URL"), /HTTP or HTTPS/);
    assert.throws(() => normalizeHttpBaseUrl("https://user@gaia.example.test", "GAIA_URL"), /credentials/);
});
test("resolves only root-relative same-origin request paths", () => {
    assert.equal(requestUrl("https://gaia.example.test", "/api/v1/health").href, "https://gaia.example.test/api/v1/health");
    assert.throws(() => requestUrl("https://gaia.example.test", "//attacker.example.test/path"), /root-relative/);
    assert.throws(() => requestUrl("https://gaia.example.test", "https://attacker.example.test/path"), /root-relative/);
});
test("encodes dynamic identifiers as one bounded path segment", () => {
    assert.equal(pathSegment("run/with spaces", "runId"), "run%2Fwith%20spaces");
    assert.throws(() => pathSegment("", "runId"), /bounded/);
    assert.throws(() => pathSegment("x".repeat(201), "runId"), /bounded/);
});
