import assert from "node:assert/strict";
import test from "node:test";
import { ApiClientError } from "../src/clients/AuthClient.js";
import { MediaClient } from "../src/clients/MediaClient.js";
import type { Transport } from "../src/transport/index.js";

const media = {
  id: "media-1",
  type: "image",
  mimeType: "image/png",
  signedUrl: "https://delivery.example/media",
  signedUrlExpiresAt: "2026-08-09T20:00:00.000Z",
  fileSize: 42,
  origin: "uploaded",
  status: "ready",
  createdAt: "2026-08-09T19:00:00.000Z",
  updatedAt: "2026-08-09T19:00:00.000Z",
} as const;

test('downloads original images through authenticated GAIA transport with cancellation', async () => {
  const signal = new AbortController().signal;
  const original = new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/webp' } });
  const client = new MediaClient({ request: async (path, init, token) => {
    assert.equal(path, '/media/media%2F1/download');
    assert.equal(init.signal, signal);
    assert.equal(token, 'fixture-token');
    return original;
  } } satisfies Transport);
  assert.equal(await client.downloadImage('media/1', { signal, token: 'fixture-token' }), original);
  const unavailable = new MediaClient({ request: async () => Response.json({ code: 'media_not_found' }, { status: 404 }) });
  await assert.rejects(unavailable.downloadImage('missing'), ApiClientError);
});

test("lists media with server-side paging and filters", async () => {
  let observedPath = "";
  let observedToken: string | undefined;
  const client = new MediaClient({
    request: async (path, init, token) => {
      observedPath = path;
      observedToken = token;
      assert.equal(init.method, "GET");
      return Response.json({ items: [media], nextCursor: "next" });
    },
  } satisfies Transport);

  const result = await client.listMedia({
    cursor: "cursor",
    limit: 25,
    type: "image",
    origin: "uploaded",
    query: "diagram",
    sort: "oldest",
  }, { token: "access-token" });

  assert.equal(observedPath, "/media?cursor=cursor&limit=25&type=image&origin=uploaded&query=diagram&sort=oldest");
  assert.equal(observedToken, "access-token");
  assert.deepEqual(result, { items: [media], nextCursor: "next" });
});

test("gets, lists, unlists, and permanently deletes one media item", async () => {
  const abortController = new AbortController();
  const calls: Array<{
    path: string;
    method: string | undefined;
    requestId: string | null;
    signal: AbortSignal | null | undefined;
  }> = [];
  const client = new MediaClient({
    request: async (path, init) => {
      calls.push({
        path,
        method: init.method,
        requestId: new Headers(init.headers).get("x-request-id"),
        signal: init.signal,
      });
      return init.method === "DELETE" && !path.endsWith("/library")
        ? new Response(null, { status: 204 })
        : Response.json(media);
    },
  } satisfies Transport);

  const options = {
    headers: { "x-request-id": "request-1" },
    signal: abortController.signal,
  };
  await client.getMedia("media/1", options);
  await client.addToLibrary("media/1", options);
  await client.removeFromLibrary("media/1", options);
  await client.deleteMedia("media/1", options);

  assert.deepEqual(calls, [
    { path: "/media/media%2F1", method: "GET", requestId: "request-1", signal: abortController.signal },
    { path: "/media/media%2F1/library", method: "PUT", requestId: "request-1", signal: abortController.signal },
    { path: "/media/media%2F1/library", method: "DELETE", requestId: "request-1", signal: abortController.signal },
    { path: "/media/media%2F1", method: "DELETE", requestId: "request-1", signal: abortController.signal },
  ]);
});

test("preserves typed media deletion conflicts", async () => {
  const client = new MediaClient({
    request: async () => Response.json({
      error: "Media is still referenced by durable content.",
      code: "media_in_use",
      retryable: false,
    }, { status: 409 }),
  } satisfies Transport);

  await assert.rejects(client.deleteMedia("media-1"), (error: unknown) => {
    assert.ok(error instanceof ApiClientError);
    assert.equal(error.status, 409);
    assert.equal(error.code, "media_in_use");
    assert.equal(error.retryable, false);
    return true;
  });
});
