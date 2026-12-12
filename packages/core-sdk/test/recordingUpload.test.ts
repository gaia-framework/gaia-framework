import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { ApiClientError } from "../src/clients/AuthClient.js";
import { MediaClient } from "../src/clients/MediaClient.js";
import type { Transport } from "../src/transport/index.js";

const uploadId = "ab".repeat(32);
const start = "/media/uploads";
const part = (index: number) => `${start}/${uploadId}/parts/${index}`;
const complete = `${start}/${uploadId}/complete`;
const saved = { id: "saved-recording", type: "audio", mimeType: "audio/wav" };
const acknowledged = () => new Response(null, { status: 204 });

test("uploads hashed slices with caller credentials and reports confirmed bytes including the short last part", async () => {
  const chunks = [Uint8Array.of(0, 1, 255), Uint8Array.of(2, 3, 4), Uint8Array.of(128)];
  const file = new Blob(chunks);
  const signal = new AbortController().signal;
  const paths: string[] = [];
  const progress: number[][] = [];
  const transport: Transport = {
    async request(path, init, token) {
      paths.push(path);
      const headers = new Headers(init.headers);
      assert.equal(headers.get("x-request-id"), "test-upload");
      assert.equal(token, "delegated-token");
      assert.equal(init.signal, signal);

      if (init.method === "PUT") {
        assert.equal(headers.get("content-type"), "application/octet-stream");
        assert.ok(init.body instanceof Blob);
        const index = path === part(2) ? 2 : 0;
        assert.deepEqual(new Uint8Array(await init.body.arrayBuffer()), chunks[index]);
        return acknowledged();
      }

      assert.equal(init.method, "POST");
      assert.equal(headers.get("content-type"), "application/json");
      assert.equal(typeof init.body, "string");
      const body = JSON.parse(String(init.body));
      if (path === start) {
        assert.deepEqual(body, {
          fileName: "Voice note.wav",
          mimeType: "audio/wav",
          size: 7,
          partHashes: chunks.map(chunk => createHash("sha256").update(chunk).digest("hex")),
        });
        return Response.json({ uploadId, missingParts: [2, 0] });
      }

      assert.equal(path, complete);
      assert.deepEqual(body, {});
      return Response.json(saved, { status: 201 });
    },
  };

  const result = await new MediaClient(transport).uploadRecording(file, "Voice note.wav", "audio/wav", 3, {
    token: "delegated-token",
    signal,
    headers: { "x-request-id": "test-upload" },
    onProgress: (sent, total) => progress.push([sent, total]),
  });

  assert.deepEqual(result, saved);
  assert.deepEqual(paths, [start, part(2), part(0), complete]);
  assert.deepEqual(progress, [[3, 7], [4, 7], [7, 7]]);
});

test("reselecting an interrupted MP4 from another client resumes with the same manifest and only missing bytes", async () => {
  const manifests: string[] = [];
  const paths: string[] = [];
  const transport: Transport = {
    async request(path, init) {
      paths.push(path);
      if (path === start) {
        manifests.push(String(init.body));
        return Response.json({ uploadId, missingParts: manifests.length === 1 ? [0, 1] : [1] });
      }
      if (path === part(0)) throw new TypeError("Response lost after the server stored part zero");
      if (path === part(1)) return acknowledged();

      assert.equal(path, complete);
      return Response.json({ id: "saved-clip", type: "video", mimeType: "video/mp4" });
    },
  };

  const attempt = () => new MediaClient(transport).uploadRecording(new Blob(["abcdef"]), "clip.mp4", "video/mp4", 3);
  await assert.rejects(attempt(), /Response lost/);
  assert.deepEqual(paths, [start, part(0)]);

  assert.equal((await attempt()).id, "saved-clip");
  assert.equal(manifests.length, 2);
  assert.equal(manifests[0], manifests[1]);
  assert.equal(JSON.parse(manifests[0]).partHashes.length, 2);
  assert.deepEqual(paths, [start, part(0), start, part(1), complete]);
});

test("a fully transferred recording can be finalized after reconnecting without another PUT", async () => {
  const paths: string[] = [];
  const client = new MediaClient({
    async request(path) {
      paths.push(path);
      return path === start ? Response.json({ uploadId, missingParts: [] }) : Response.json(saved);
    },
  });

  const result = await client.uploadRecording(new Blob(["abc"]), "sample.wav", "audio/wav", 8 * 1024 ** 2);
  assert.deepEqual(result, saved);
  assert.deepEqual(paths, [start, complete]);
});

for (const failure of [
  { stage: "start", paths: [start], status: 401, code: "unauthorized" },
  { stage: "part", paths: [start, part(0)], status: 403, code: "forbidden" },
  { stage: "completion", paths: [start, part(0), complete], status: 409, code: "upload_incomplete" },
]) {
  test(`propagates typed ${failure.stage} errors and stops without submitting later requests`, async () => {
    const calls: string[] = [];
    const client = new MediaClient({
      async request(path) {
        calls.push(path);
        if (path === failure.paths.at(-1)) {
          return Response.json({ code: failure.code, retryable: false }, { status: failure.status });
        }
        return path === start ? Response.json({ uploadId, missingParts: [0] }) : acknowledged();
      },
    });

    await assert.rejects(client.uploadRecording(new Blob(["a"]), "a.wav", "audio/wav", 1), error => {
      assert.ok(error instanceof ApiClientError);
      assert.equal(error.status, failure.status);
      assert.equal(error.code, failure.code);
      assert.equal(error.retryable, false);
      return true;
    });
    assert.deepEqual(calls, failure.paths);
  });
}

test("rejects empty files and invalid chunk sizes before starting the upload", async () => {
  const client = new MediaClient({ request: async () => assert.fail("Unexpected request") });

  await assert.rejects(client.uploadRecording(new Blob(), "a.wav", "audio/wav", 1), /size/);
  for (const size of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 8 * 1024 ** 2 + 1]) {
    await assert.rejects(client.uploadRecording(new Blob(["a"]), "a.wav", "audio/wav", size), /size/);
  }
});

test("rejects malformed session IDs and invalid or duplicate missing part indexes before writing bytes", async () => {
  const badSessions = [
    { uploadId: "../other", missingParts: [0] },
    { uploadId: [uploadId], missingParts: [0] },
    { uploadId },
    ...[[0, 0], [-1], [1], [0.5], ["0"]].map(missingParts => ({ uploadId, missingParts })),
  ];

  for (const session of badSessions) {
    const calls: string[] = [];
    const client = new MediaClient({
      async request(path) {
        calls.push(path);
        return Response.json(session);
      },
    });

    await assert.rejects(client.uploadRecording(new Blob(["a"]), "a.wav", "audio/wav", 1), /Invalid upload session/);
    assert.deepEqual(calls, [start]);
  }
});

test("rejects a missing media ID or a completed item of the wrong type", async () => {
  for (const result of [{ type: "audio" }, { id: "", type: "audio" }, { id: "other", type: "video" }]) {
    const client = new MediaClient({
      async request(path) {
        return path === start ? Response.json({ uploadId, missingParts: [] }) : Response.json(result);
      },
    });

    await assert.rejects(client.uploadRecording(new Blob(["a"]), "a.wav", "audio/wav", 1));
  }
});

test("cancellation before or during the final slice prevents even the manifest POST", async () => {
  const client = new MediaClient({ request: async () => assert.fail("Unexpected request") });
  const controller = new AbortController();
  const file = new Blob(["a"]);

  await assert.rejects(client.uploadRecording(file, "a.wav", "audio/wav", 1, {
    signal: AbortSignal.abort(),
  }), { name: "AbortError" });

  const slice = file.slice.bind(file);
  file.slice = (...args) => {
    controller.abort();
    return slice(...args);
  };

  await assert.rejects(client.uploadRecording(file, "a.wav", "audio/wav", 1, {
    signal: controller.signal,
  }), { name: "AbortError" });
});

test("cancelling at a progress boundary stops the next part or finalization", async () => {
  for (const stopAt of [0, 1, 2]) {
    const controller = new AbortController();
    const calls: string[] = [];
    const client = new MediaClient({
      async request(path) {
        calls.push(path);
        return path === start ? Response.json({ uploadId, missingParts: [0, 1] }) : acknowledged();
      },
    });

    await assert.rejects(client.uploadRecording(new Blob(["ab"]), "a.wav", "audio/wav", 1, {
      signal: controller.signal,
      onProgress: sent => {
        if (sent === stopAt) controller.abort();
      },
    }), { name: "AbortError" });
    assert.deepEqual(calls, [start, part(0), part(1)].slice(0, stopAt + 1));
  }
});
