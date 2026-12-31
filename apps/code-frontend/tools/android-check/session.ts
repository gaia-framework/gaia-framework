// Dedicated operator tool. A paired read never gives the server access to ADB.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

function digest(bytes: string | Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function endpoint(value: string) {
  const url = new URL(value);
  const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/api\/v1\/?$/.test(url.pathname)
  )
    throw new Error('Expected a trusted HTTPS API base ending in /api/v1');
  return url.origin + '/api/v1';
}

interface Capture {
  png: Buffer;
  info: {
    layout: string;
    api: number | string;
    sourceSha256: string;
    pngSha256: string;
    width: number;
    height: number;
  };
}

interface SessionFile {
  path: string;
  revision: string;
  content: string;
}

interface Session {
  id: string;
  targetId: string;
  state: string;
  review?: { revision: string };
  version: number;
}

type ReadResult = Session | SessionFile;

export async function verify(
  { id, path, layout }: { id: string; path: string; layout: string },
  get: (path: string) => ReadResult | Promise<ReadResult>,
  render: (html: string, layout: string) => Capture | Promise<Capture>,
) {
  if (
    !/^[a-zA-Z0-9_-]{1,80}$/.test(id) ||
    !['phone', 'tablet'].includes(layout) ||
    !/^[\w ./-]+\.html?$/i.test(path) ||
    path.split('/').some((p) => !p || p === '.' || p === '..')
  )
    throw new Error('Choose a session, a repository-relative HTML document and a phone or tablet.');
  const session = '/code/sessions/' + id;
  async function snapshot() {
    const row = await get(session);
    if (
      !row || !('id' in row) ||
      row.id !== id ||
      !row.targetId ||
      row.state !== 'review' ||
      !row.review?.revision ||
      !Number.isSafeInteger(row.version)
    )
      throw new Error('Refresh the session and wait for a review.');
    const file = await get(session + '/file?path=' + encodeURIComponent(path));
    if (
      !file || !('path' in file) ||
      file.path !== path ||
      !file.revision ||
      typeof file.content !== 'string' ||
      Buffer.byteLength(file.content) > 256 * 1024
    )
      throw new Error('Expected an authorized HTML file up to 256 KiB.');
    return {
      target: row.targetId,
      version: row.version,
      review: row.review.revision,
      file: file.revision,
      content: file.content,
    };
  }
  const before = await snapshot();
  const { png, info } = await render(before.content, layout);
  if (
    info.layout !== layout ||
    info.sourceSha256 !== digest(before.content) ||
    info.pngSha256 !== digest(png) ||
    png.length < 24 ||
    png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
    info.width !== png.readUInt32BE(16) ||
    info.height !== png.readUInt32BE(20)
  )
    throw new Error('Capture failed integrity checks.');
  const after = await snapshot();
  if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error('Review or file changed during capture.');
  return {
    png,
    receipt: {
      type: 'android-webview',
      session: id,
      path,
      target: before.target,
      version: before.version,
      revision: before.review,
      fileRevision: before.file,
      layout,
      api: info.api,
      width: info.width,
      height: info.height,
      sourceSha256: info.sourceSha256,
      pngSha256: info.pngSha256,
    },
  };
}

async function render(content: string, layout: string): Promise<Capture> {
  const directory = await mkdtemp(join(tmpdir(), 'code-android-check-'));
  try {
    const input = join(directory, 'source.html');
    const output = join(directory, 'result.png');
    await writeFile(input, content, { flag: 'wx', mode: 0o600 });
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [join(import.meta.dirname, 'capture.ts'), input, output, layout],
      {
        windowsHide: true,
        env: {
          ANDROID_HOME: process.env.ANDROID_HOME,
          JAVA_HOME: process.env.JAVA_HOME,
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          TEMP: directory,
          TMP: directory,
          TMPDIR: directory,
          HOME: process.env.HOME,
          USERPROFILE: process.env.USERPROFILE,
          LOCALAPPDATA: process.env.LOCALAPPDATA,
          GAIA_PREVIEW_TEMP: process.env.GAIA_PREVIEW_TEMP ?? tmpdir(),
        },
      },
    );
    return { png: await readFile(output), info: JSON.parse(stdout.trim().split('\n').at(-1) ?? '') };
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function main() {
  const [base, id, path, layout, output] = process.argv.slice(2);
  if (!output?.endsWith('.png') || process.stdin.isTTY)
    throw new Error(
      'Provide API, task, path, layout, new .png destination and a one-time pairing code via redirected input.',
    );
  const api = endpoint(base);
  let code = '';
  for await (const chunk of process.stdin) {
    code += chunk;
    if (code.length > 128) throw new Error('Invalid pairing code.');
  }
  let token: string | undefined;
  async function request(route: string, body?: Record<string, string>) {
    const response = await fetch(api + route, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(30000),
      headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new Error('Code API returned HTTP ' + response.status);
    return response.status === 204 ? null : response.json();
  }
  token = (await request('/code/exchange', { code: code.trim() })).token;
  assert.ok(token);
  try {
    const { png, receipt } = await verify({ id, path, layout }, request, render);
    await writeFile(output, png, { flag: 'wx', mode: 0o600 });
    try {
      await writeFile(output + '.json', JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    } catch (error) {
      await rm(output);
      throw error;
    }
    console.log('Captured a revision-checked Android WebView preview. No repository edits were made.');
  } finally {
    await request('/code/logout', {});
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message.split('\n')[0] : 'Device preview failed.');
    process.exitCode = 1;
  }
}
