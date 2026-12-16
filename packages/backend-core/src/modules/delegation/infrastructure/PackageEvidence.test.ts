import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { packageEvidence, validPackageEvidence } from './PackageEvidence.js';

const name = '@fixture/sdk';
const version = '2.1.0-beta.1';
const label = 'npm ' + name + '@' + version;
const bytes = gzipSync('test fixture only');
const sri = (data: Buffer, algorithm = 'sha512') =>
  algorithm + '-' + createHash(algorithm).update(data).digest('base64');
const pinned = 'artifact ' + name + '@' + version + ' ' + sri(bytes);
const tarball = 'https://registry.npmjs.org/@fixture/sdk/-/sdk-2.1.0-beta.1.tgz';
const publication = { name, version, dist: { tarball, integrity: sri(bytes) } };
const check = (input = label, signal = new AbortController().signal) => packageEvidence(input, signal);

function respond(...responses: Response[]) {
  const calls: Array<{ url: string; options?: RequestInit }> = [];
  globalThis.fetch = async (input, options) => {
    calls.push({ url: String(input), options });
    const next = responses.shift();
    if (!next) throw new Error('Unexpected request');
    return next;
  };
  return calls;
}

function streamed() {
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 1));
        controller.enqueue(bytes.subarray(1, 2));
        controller.enqueue(bytes.subarray(2));
        controller.close();
      },
    }),
    { headers: { 'Content-Length': String(bytes.length) } },
  );
}

function oversized() {
  const data = Buffer.alloc(1024 * 1024);
  const stats = { chunks: 0, cancelled: false };
  const response = new Response(
    new ReadableStream(
      {
        pull(controller) {
          stats.chunks++;
          controller.enqueue(data);
        },
        cancel() {
          stats.cancelled = true;
        },
      },
      { highWaterMark: 0 },
    ),
  );
  return { response, stats };
}

describe('Delegated npm artifact proof', () => {
  const original = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = original;
  });

  it('binds the digest of every downloaded byte to the reviewed version and optional exact pin', async () => {
    for (const step of [label, pinned]) {
      const calls = respond(Response.json(publication), streamed());
      const result = await check(step);
      assert.equal(result.done, true);
      assert.ok(result.detail.includes(sri(bytes)));
      assert.deepEqual(
        calls.map((c) => c.url),
        ['https://registry.npmjs.org/%40fixture%2Fsdk/2.1.0-beta.1', tarball],
      );
      for (const { options } of calls) {
        assert.equal(options?.redirect, 'error');
        assert.equal(options?.credentials, 'omit');
        assert.equal(options?.cache, 'no-store');
        assert.equal(new Headers(options?.headers).get('authorization'), null);
        assert.ok(options?.signal);
      }
    }
  });

  it('supports single strong SHA-2 metadata digests for unscoped packages', async () => {
    const file = 'https://registry.npmjs.org/sdk/-/sdk-1.0.0.tgz';
    for (const algorithm of ['sha256', 'sha384', 'sha512']) {
      respond(
        Response.json({
          name: 'sdk',
          version: '1.0.0',
          dist: { integrity: sri(bytes, algorithm), tarball: file },
        }),
        streamed(),
      );
      assert.equal((await check('npm sdk@1.0.0')).done, true);
    }
  });

  it('rejects arbitrary locations, tags, malformed versions and noncanonical pins before network access', async () => {
    const calls = respond();
    for (const invalid of [
      'npm ../../admin@1.0.0',
      'npm sdk@latest',
      'npm sdk@^1.0.0',
      'npm sdk@01.0.0',
      'npm sdk@1.0.0-beta..1',
      'npm sdk@1.0.0-beta.02',
      'npm sdk@1.0.0-rc.',
      label + '\n',
      label + ' extra',
      'artifact sdk@1.0.0',
      pinned + '=',
      pinned.slice(0, -2),
      pinned.replace('sha512-', 'sha1-'),
    ]) {
      assert.equal(validPackageEvidence(invalid), false);
      await assert.rejects(check(invalid), { status: 'incomplete' });
    }
    assert.equal(calls.length, 0);
  });

  it('never follows a metadata-supplied origin, redirect, query or path alias', async () => {
    const untrusted = [
      tarball.replace('registry.npmjs.org', 'registry.npmjs.org.example.org'),
      tarball.replace('https://', 'https://user@'),
      tarball.replace('https:', 'http:'),
      tarball.replace('/-/', '/../sdk/-/'),
      tarball + '?token=test',
      tarball + '#fragment',
      tarball.replace('sdk-', 'other-'),
    ];
    for (const url of untrusted) {
      const calls = respond(Response.json({ ...publication, dist: { ...publication.dist, tarball: url } }));
      await assert.rejects(check(), { status: 'incomplete' });
      assert.equal(calls.length, 1);
    }
    for (const wrong of [
      { ...publication, name: 'sdk' },
      { ...publication, version: '2.1.0' },
      { ...publication, dist: { tarball, integrity: 'sha512-AA==' } },
    ]) {
      const calls = respond(Response.json(wrong));
      await assert.rejects(check(), { status: 'incomplete' });
      assert.equal(calls.length, 1);
    }
    respond(Response.redirect('https://example.org'));
    await assert.rejects(check());
  });

  it('keeps an unpublished, missing, substituted or damaged archive unverified', async () => {
    const absent = () => new Response('unavailable', { status: 404 });
    respond(absent());
    assert.equal((await check()).done, false);
    respond(Response.json(publication), absent());
    assert.equal((await check()).done, false);
    const other = gzipSync('different bytes');
    const calls = respond(Response.json({ ...publication, dist: { tarball, integrity: sri(other) } }));
    assert.equal((await check(pinned)).done, false);
    assert.equal(calls.length, 1);
    respond(Response.json(publication), new Response(other));
    assert.equal((await check()).done, false);
    const plaintext = Buffer.from('plaintext in place of an archive');
    respond(
      Response.json({ ...publication, dist: { tarball, integrity: sri(plaintext) } }),
      new Response(plaintext),
    );
    assert.equal((await check()).done, false);
  });

  it('bounds metadata and compressed bytes with and without a declared size and cancels early', async () => {
    const manifest = oversized();
    respond(manifest.response);
    await assert.rejects(check(), { status: 'incomplete' });
    assert.deepEqual(manifest.stats, { chunks: 2, cancelled: true });
    const archive = oversized();
    respond(Response.json(publication), archive.response);
    await assert.rejects(check(), { status: 'incomplete' });
    assert.deepEqual(archive.stats, { chunks: 33, cancelled: true });
    const declared = oversized();
    declared.response.headers.set('Content-Length', String(40 * 1024 * 1024));
    respond(Response.json(publication), declared.response);
    await assert.rejects(check(), { status: 'incomplete' });
    assert.deepEqual(declared.stats, { chunks: 0, cancelled: true });
    for (const length of [0, bytes.length + 1, bytes.length - 1]) {
      respond(
        Response.json(publication),
        new Response(bytes, { headers: { 'Content-Length': String(length) } }),
      );
      await assert.rejects(check(), { status: 'incomplete' });
    }
  });

  it('honors pre-abort and cancels a stalled read without accepting a partial stream', async () => {
    const calls = respond();
    await assert.rejects(check(label, AbortSignal.abort()), { name: 'AbortError' });
    assert.equal(calls.length, 0);
    const control = new AbortController();
    let cancelled = false;
    const pending = new Response(
      new ReadableStream(
        {
          pull() {
            control.abort();
          },
          cancel() {
            cancelled = true;
          },
        },
        { highWaterMark: 0 },
      ),
    );
    respond(Response.json(publication), pending);
    await assert.rejects(check(label, control.signal), { name: 'AbortError' });
    assert.equal(cancelled, true);
  });

  it('never exposes provider errors or registry content as proof text', async () => {
    respond(new Response('fixture-secret', { status: 429, headers: { 'Retry-After': '12' } }));
    await assert.rejects(check(), { message: 'rate_limited', delay: 12_000 });
    respond(new Response('fixture-secret'));
    await assert.rejects(check(), { message: 'incomplete' });
    globalThis.fetch = async () => {
      throw new Error('fixture-secret');
    };
    await assert.rejects(check(), { message: 'unavailable' });
  });
});
