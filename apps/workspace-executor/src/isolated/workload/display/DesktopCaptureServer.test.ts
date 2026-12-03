import assert from 'node:assert/strict';
import type { Socket } from 'node:net';
import { test } from 'node:test';
import { DesktopFrameFanout } from './DesktopCaptureServer.js';

function reader() {
  return {
    writes: [] as Buffer[], destroyed: false, writableLength: 0,
    write(frame: Buffer) { this.writes.push(Buffer.from(frame)); }, destroy() { this.destroyed = true; }
  };
}

function header() {
  const h = Buffer.alloc(32);
  h.write('DKIF');
  h.writeUInt16LE(32, 6);
  h.write('VP80', 8);
  h.writeUInt16LE(1280, 12);
  h.writeUInt16LE(800, 14);
  h.writeUInt32LE(30, 16);
  h.writeUInt32LE(1, 20);
  return h;
}

function frame(key: boolean, pts: number) {
  const f = Buffer.alloc(20);
  f.writeUInt32LE(8);
  f.writeUInt32LE(pts, 4);
  f[12] = key ? 0 : 1;
  return f;
}
test('shares identical IVF without replaying deltas before a new reader has a keyframe', () => {
  const fan = new DesktopFrameFanout(30), a = reader(), b = reader();
  const h = header(), k = frame(true, 12), d = frame(false, 13), k2 = frame(true, 14);
  assert.ok(fan.add(a as unknown as Socket));
  const payload = Buffer.concat([h, k]);
  for (const byte of payload) fan.consume(Buffer.from([byte]));
  assert.ok(fan.add(b as unknown as Socket));
  fan.consume(Buffer.concat([d, k2]));
  assert.deepEqual(a.writes, [h, k, d, k2]);
  assert.deepEqual(b.writes, [h, k2]);
  a.writableLength = 512 * 1024;
  fan.consume(frame(false, 15));
  assert.ok(a.destroyed);
  assert.equal(b.writes.length, 3);
  assert.equal(b.destroyed, false);
  fan.close();
  assert.ok(b.destroyed);
});
test('bounds reader count, header format and frame allocation', () => {
  const fan = new DesktopFrameFanout(30);
  const a = Array.from({ length: 6 }, reader);
  assert.deepEqual(a.map(s => fan.add(s as unknown as Socket)), [true, true, true, true, true, false]);
  assert.equal(fan.remove(a[0] as unknown as Socket), 4);
  assert.ok(fan.add(a[5] as unknown as Socket));
  assert.throws(() => new DesktopFrameFanout(60).consume(header()), /format/);
  const p = frame(true, 0);
  p.writeUInt32LE(256 * 1024 + 1);
  assert.throws(() => fan.consume(Buffer.concat([header(), p])), /length/);
  fan.close();
});
