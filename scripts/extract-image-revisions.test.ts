import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { extractImageRevisions } from "./extract-image-revisions.ts";

test("image extraction bootstrap runs with native Node stripping before dependencies install", () => {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./extract-image-revisions.ts', import.meta.url))], {
        input: JSON.stringify({ config: { Labels: { "org.opencontainers.image.revision": "current" } } }),
        encoding: 'utf8',
        env: { ...process.env, NODE_OPTIONS: '' },
        timeout: 5000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'current');
});

test("extracts and sorts revisions from single and multi-platform image metadata", () => {
    assert.deepEqual(extractImageRevisions({
        "linux/arm64": {
            config: { Labels: { "org.opencontainers.image.revision": "revision-b" } },
        },
        "linux/amd64": {
            config: { Labels: { "org.opencontainers.image.revision": "revision-a" } },
        },
        duplicate: {
            config: { Labels: { "org.opencontainers.image.revision": "revision-a" } },
        },
    }), ["revision-a", "revision-b"]);
});

test("ignores unrelated and malformed image metadata", () => {
    assert.deepEqual(extractImageRevisions({
        config: { Labels: { other: "value" } },
        nested: [null, "value", { config: { Labels: null } }],
    }), []);
});
