import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { releaseEvidence } from './ReleaseEvidence.js';

const head = 'a'.repeat(40);
const other = 'b'.repeat(40);
const label = 'checks org/project#42 ' + head + ' Build Android';
const signal = new AbortController().signal;
const verify = (step: string) => releaseEvidence(step, 'isolated-fixture', signal);
const pull = (sha: string) => ({ number: 42, head: { sha }, base: { repo: { full_name: 'org/project' } } });
const success = { name: 'Build Android', status: 'completed', conclusion: 'success', head_sha: head };
const checks = (...runs: unknown[]) => ({ total_count: runs.length, check_runs: runs });
const asset = { id: 123, name: 'app.zip', state: 'uploaded', size: 32 };
const release = {
  html_url: 'https://github.com/org/project/releases/tag/v1.0.0',
  tag_name: 'v1.0.0',
  draft: false,
  published_at: '2024-12-11T14:03:32Z',
  assets: [asset],
};
const lock = 'lock org/project @org/sdk@1.2.3';

function lockData(text: string, path = 'package-lock.json') {
  const file = { path, sha: head, size: Buffer.byteLength(text), mode: '100644' };
  const root = { truncated: false, tree: [file] };
  const blob = { encoding: 'base64', sha: head, content: Buffer.from(text).toString('base64') };
  return { file, root, blob };
}

function from(...responses: unknown[]) {
  const paths: string[] = [];
  globalThis.fetch = async (input, options) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://api.github.com');
    assert.ok(url.pathname.startsWith('/repos/org/project/'));
    assert.equal(options?.redirect, 'error');
    assert.equal(options?.signal, signal);
    paths.push(url.pathname);
    const response = responses.shift();
    assert.notEqual(response, undefined, 'Unexpected request');
    return response instanceof Response ? response : Response.json(response);
  };
  return paths;
}

describe('Independent release evidence', () => {
  const original = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = original;
  });

  it('checks asset bytes and never forwards the OAuth token to the signed asset URL', async () => {
    const bytes = Buffer.from('Synthetic release');
    const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
    const target = { ...release, assets: [{ ...asset, size: bytes.length, digest }] };
    const step = 'asset org/project v1.0.0 app.zip ' + digest;
    const locations: string[] = [];
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      locations.push(url.hostname);
      if (url.hostname === 'release-assets.githubusercontent.com') {
        assert.equal(new Headers(init?.headers).has('Authorization'), false);
        assert.equal(init?.redirect, 'error');
        return new Response(bytes);
      }
      if (url.pathname.endsWith('/assets/123'))
        return Response.redirect('https://release-assets.githubusercontent.com/file', 302);
      return Response.json(target);
    };
    assert.equal((await verify(step)).done, true);
    assert.equal(locations.length, 4);
    globalThis.fetch = async (input) =>
      String(input).endsWith('/assets/123')
        ? Response.redirect('https://untrusted.test/log', 302)
        : Response.json(target);
    await assert.rejects(verify(step));
    globalThis.fetch = async (input) =>
      String(input).endsWith('/assets/123') ? new Response('x'.repeat(bytes.length)) : Response.json(target);
    assert.equal((await verify(step)).done, false);
  });

  it('pins a successful named check to both reads of the current PR head', async () => {
    const paths = from(pull(head), checks(success), pull(head));
    assert.equal((await verify(label)).done, true);
    assert.deepEqual(paths, [
      '/repos/org/project/pulls/42',
      '/repos/org/project/commits/' + head + '/check-runs',
      '/repos/org/project/pulls/42',
    ]);
    from(pull(head), checks(success), pull(other));
    assert.equal((await verify(label)).done, false);
    from(pull(other));
    assert.equal((await verify(label)).done, false);
  });

  it('rejects incomplete reads, pending, duplicate and unrelated checks', async () => {
    for (const values of [
      [success, success],
      [{ ...success, head_sha: other }],
      [{ ...success, status: 'queued' }],
      [{ ...success, name: 'Build' }],
      [{ ...success, conclusion: 'neutral' }],
    ]) {
      from(pull(head), checks(...values));
      assert.equal((await verify(label)).done, false);
    }
    from(pull(head), { ...checks(success), total_count: 2 });
    await assert.rejects(verify(label), { message: 'incomplete' });
    from(
      pull(head),
      Response.json(checks(success), { headers: { link: '<https://other.invalid/>; rel="next"' } }),
    );
    await assert.rejects(verify(label), { message: 'incomplete' });
  });

  it('binds the uploaded asset to an exact published release', async () => {
    const step = 'asset org/project v1.0.0 app.zip';
    from(release);
    assert.equal((await verify(step)).done, true);
    for (const value of [
      { draft: true },
      { published_at: null },
      { assets: [{ ...asset, size: 0 }] },
      { assets: [{ ...asset, state: 'starter' }] },
      { assets: [{ ...asset, name: 'App.zip' }] },
    ]) {
      from({ ...release, ...value });
      assert.equal((await verify(step)).done, false);
    }
    from({ ...release, tag_name: 'v1.0.1' });
    await assert.rejects(verify(step), { message: 'incomplete' });
  });

  it('reads published versions only from immutable root npm, Yarn and pnpm lockfiles', async () => {
    const npm = { lockfileVersion: 3, packages: { 'node_modules/@org/sdk': { version: '1.2.3' } } };
    const yarn = {
      __metadata: { version: 8 },
      '@org/sdk@npm:^1.0.0': { version: '1.2.3', resolution: '@org/sdk@npm:1.2.3' },
    };
    const pnpm = { lockfileVersion: '9.0', packages: { '@org/sdk@1.2.3': {} } };
    for (const file of [
      lockData(JSON.stringify(npm)),
      lockData(JSON.stringify(yarn), 'yarn.lock'),
      lockData(JSON.stringify(pnpm), 'pnpm-lock.yaml'),
    ]) {
      from(file.root, file.blob, file.root);
      assert.equal((await verify(lock)).done, true);
    }
  });

  it('does not certify changed files, symlinks, unbounded inputs or conflicting resolutions', async () => {
    const root = { 'node_modules/@org/sdk': { version: '1.2.3' } };
    const file = lockData(JSON.stringify({ lockfileVersion: 3, packages: root }));
    const entry = { ...file.file, mode: '120000' };
    from({ ...file.root, tree: [entry] });
    await assert.rejects(verify(lock), { message: 'incomplete' });
    from({ ...file.root, tree: [{ ...file.file, size: 1_100_000 }] });
    await assert.rejects(verify(lock), { message: 'incomplete' });
    from(file.root, file.blob, { ...file.root, tree: [{ ...file.file, sha: other }] });
    assert.equal((await verify(lock)).done, false);
    const packages = { ...root, 'node_modules/nested/node_modules/@org/sdk': { version: '1.0.0' } };
    const mixed = lockData(JSON.stringify({ lockfileVersion: 3, packages }));
    from(mixed.root, mixed.blob);
    assert.equal((await verify(lock)).done, false);
  });

  it('rejects arbitrary origins, incomplete parameters and aborted reads, and discards upstream body text', async () => {
    const requests = from();
    for (const text of [
      'asset org/../a v1 a',
      'lock org/project ../pkg@9',
      'checks org/project#42 fff lint',
    ]) {
      await assert.rejects(verify(text), { message: 'incomplete' });
    }
    await assert.rejects(releaseEvidence(label, 'fixture', AbortSignal.abort()));
    assert.deepEqual(requests, []);
    from(new Response('private upstream body', { status: 429 }));
    await assert.rejects(verify(label), { message: 'rate_limited' });
  });
});
