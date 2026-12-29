import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readBridgeKey, readConfiguration } from '../../native/configuration.mts';

async function fixture(t: import('node:test').TestContext) {
  const directory = await mkdtemp(join(tmpdir(), 'gaia-browser-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('bridge reads local JSON with a Windows BOM and rejects invalid configuration files', async (t) => {
  const directory = await fixture(t);
  const file = join(directory, 'bridge.json');
  await writeFile(file, '\uFEFF{"enabled":true}');
  assert.deepEqual(await readConfiguration(file), { enabled: true });
  await assert.rejects(readConfiguration(directory), /Invalid bridge file/);
  await assert.rejects(readConfiguration(join(directory, 'bridge.key')), /JSON/);
  await assert.rejects(readConfiguration(directory + '/nested/../bridge.json'), /Invalid bridge file/);
  await writeFile(file, '[]');
  await assert.rejects(readConfiguration(file), /Invalid bridge configuration/);
  await writeFile(file, Buffer.alloc(1024 * 1024 + 1));
  await assert.rejects(readConfiguration(file), /Invalid bridge file/);
});

test('registration and startup require a local 32-byte bridge key', async (t) => {
  const file = join(await fixture(t), 'key');
  await assert.rejects(readBridgeKey('relative.key'), /absolute path/);
  for (const count of [31, 33]) {
    await writeFile(file, Buffer.alloc(count));
    await assert.rejects(readBridgeKey(file), /bridge/);
  }
  const bytes = Buffer.alloc(32, 1);
  await writeFile(file, bytes);
  assert.deepEqual(await readBridgeKey(file), bytes);
});
