import assert from 'node:assert/strict';
import createKnex from 'knex';
import { createClient } from 'redis';

assert(process.send && process.env.GAIA_WEB_DISTRIBUTED_ACCEPTANCE === '1');
const configuration = JSON.parse(process.env.GAIA_CUTOVER_CONNECTION ?? '{}');
const schema = process.env.GAIA_CUTOVER_SCHEMA ?? '';

assert(configuration.host === '127.0.0.1' && /^gaia_web_[a-f0-9]{16}$/.test(configuration.database));
assert(/^allocator_cutover_[a-f0-9]{16}$/.test(schema));
assert(/^redis:\/\/127\.0\.0\.1:\d+$/.test(process.env.REDIS_URL ?? ''));

const db = createKnex({ client: 'pg', connection: configuration, searchPath: [schema] });
const redis = createClient({ url: process.env.REDIS_URL });

redis.on('error', () => undefined);
await redis.connect();
let accepting = true;
let pending = 0;
let closing = false;
let release: (() => void) | undefined;

process.on('message', message => {
  void handle(message).catch(error => {
    console.error(error instanceof Error ? error.message : 'Legacy producer failure');
    process.exit(1);
  });
});
process.send!({ type: 'ready' });

async function handle(value: unknown): Promise<void> {
  assert(value && typeof value === 'object' && 'type' in value && 'requestId' in value);

  const message = value as Record<string, unknown>;
  const reply = (data: object) => process.send!({ requestId: message.requestId, ...data });

  if (message.type === 'drain') {
    accepting = false;
    reply({ type: 'closed', pending });
    await finishDrain();

    return;
  }

  if (message.type === 'release') {
    release?.();
    reply({ type: 'released' });

    return;
  }

  assert.equal(message.type, 'allocate');

  if (!accepting) {
    reply({ type: 'rejected' });

    return;
  }

  assert(typeof message.runId === 'string');
  pending += 1;

  // Exact legacy counter protocol: RedisRunEventSequenceGenerator at 73c14ff3f^.
  const key = `gaia:runs:sequence:${message.runId}`;

  await redis.set(key, '7', { NX: true });

  const sequence = await redis.incr(key);
  const held = message.hold === true ? new Promise<void>(done => { release = done; }) : undefined;

  if (held) reply({ type: 'allocated', sequence });

  await held;
  // Publication/SQL append is deliberately separate from Redis allocation.
  await db('run_events').insert({ runId: message.runId, sequence });
  pending -= 1;

  if (!held) reply({ type: 'appended', sequence });

  await finishDrain();
}

async function finishDrain(): Promise<void> {
  if (accepting || pending || closing) return;

  closing = true;
  process.send!({ type: 'drained', pending });
  await redis.quit();
  await db.destroy();
  process.disconnect();
}
