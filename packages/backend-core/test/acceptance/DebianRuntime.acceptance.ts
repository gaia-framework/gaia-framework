import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import bcrypt from 'bcrypt';
import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import sharp from 'sharp';
import puppeteer from 'puppeteer';
import { NativeVoicePeer, LiveKitVoiceRoom, disposeVoiceMediaRuntime } from '@gaia-framework/voice-media-runtime';

// Mount at /app/debian-runtime.acceptance.ts in a built backend or consumer image.
const exec = promisify(execFile);
const directory = await mkdtemp(join(tmpdir(), 'gaia-debian-'));
const results: string[] = [];
try {
  assert.match(await readFile('/etc/os-release', 'utf8'), /VERSION_CODENAME=bookworm/);
  assert.equal(process.versions.node.split('.')[0], '24');
  assert.equal(process.getuid?.(), 10001);
  for (const command of ['chromium', 'ffmpeg', 'openssl', 'yt-dlp', 'deno']) {
    const { stdout } = await exec(command, [command === 'ffmpeg' ? '-version' : command === 'openssl' ? 'version' : '--version']);
    results.push(command + ': ' + stdout.split('\n')[0]);
    if (command === 'yt-dlp') assert.equal(stdout.trim(), '2026.08.19');
  }

  const database = new Database(':memory:');
  try {
    sqliteVec.load(database);
    assert.equal((database.prepare('select 37 * 14 as result').get() as { result: number }).result, 518);
    assert.ok((database.prepare('select vec_version() as version').get() as { version: string }).version);
  } finally { database.close(); }
  assert(await bcrypt.compare('fixture', await bcrypt.hash('fixture', 4)));
  const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#2563eb' } }).png().toBuffer();
  assert.equal((await sharp(png).metadata()).width, 20);
  results.push('SQLite, sqlite-vec, bcrypt and Sharp');

  const browser = await puppeteer.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH,
    headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    const page = await browser.newPage();
    await page.setContent('<html><body><h1>GAIA Debian</h1></body></html>');
    assert.equal(await page.$eval('h1', element => element.textContent), 'GAIA Debian');
    assert((await page.screenshot()).byteLength > 100);
    assert((await page.pdf()).byteLength > 100);
  } finally { await browser.close(); }
  results.push('Puppeteer Chromium rendering, screenshot and PDF');

  const wav = join(directory, 'tone.wav');
  const mp3 = join(directory, 'tone.mp3');
  await exec('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.3', '-ar', '24000', '-ac', '1', wav]);
  await exec('ffmpeg', ['-v', 'error', '-i', wav, mp3]);
  const bytes = await readFile(mp3);
  assert(bytes.length > 100);
  const server = createServer((_request, response) => { response.setHeader('content-type', 'audio/mpeg'); response.end(bytes); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    assert(address && typeof address !== 'string');
    const downloaded = join(directory, 'download.mp3');
    await exec('yt-dlp', ['--no-playlist', '--no-progress', '--output', downloaded, `http://127.0.0.1:${address.port}/tone.mp3`]);
    assert((await readFile(downloaded)).equals(bytes));
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  results.push('FFmpeg audio conversion and yt-dlp local media download');

  for (let index = 0; index < 3; index++) {
    const peer = new NativeVoicePeer({ control() {}, audio() {}, state() {}, dropped() {} });
    try { assert.match(await peer.createOffer(AbortSignal.timeout(15_000)), /m=audio/); }
    finally { peer.close(); }
    const room = new LiveKitVoiceRoom({ url: 'ws://127.0.0.1:1', token: 'fixture', room: 'fixture',
      identity: 'worker', microphoneIdentity: 'user', microphoneTrack: 'microphone', assistantTrack: 'assistant' },
      { audio() {}, state() {}, dropped() {} });
    await room.close();
  }
  await disposeVoiceMediaRuntime();
  results.push('Three native WebRTC offers, LiveKit resource creation and clean disposal');
  for (const path of ['/app/data', '/app/logs', '/app/tmp', '/var/lib/gaia-voice']) {
    const probe = join(path, 'debian-write-probe');
    await writeFile(probe, 'ok');
    await rm(probe);
  }
  results.push('Non-root writable runtime directories');
  console.log(JSON.stringify({ passed: true, results }));
} finally { await rm(directory, { recursive: true, force: true }); }
