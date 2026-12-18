import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CameraStream } from '../src/CameraStream.js';

const key = Buffer.from('000000016742e01faa0000000168ab00000165aa', 'hex');
const delta = Buffer.from('00000141ad', 'hex');

test('camera pictures wait for a new key frame after a drop or camera switch', () => {
  const stream = new CameraStream();
  const accept = (data: Buffer, sequence: number, timestampMs: number) =>
    stream.accept({ data, sequence, timestampMs }, 1000 + timestampMs);

  assert.equal(accept(delta, 0, 0), undefined);
  const first = accept(key, 1, 30)!;
  assert.ok(first);
  assert.equal(accept(delta, 2, 63)!.timestamp - first.timestamp, 33 * 90);
  assert.equal(accept(delta, 4, 96), undefined);
  assert.equal(accept(delta, 5, 129), undefined);
  assert.ok(accept(key, 0, 0));
  const resumed = accept(delta, 1, 17)!;
  assert.ok(resumed);
  assert.ok(stream.stillTimestamp(1000) > resumed.timestamp);
  assert.equal(accept(delta, 2, 34), undefined);
});

test('invalid, oversized or incompatible camera pictures never reach RTP', () => {
  const stream = new CameraStream();
  const wrongProfile = Buffer.from(key);
  wrongProfile[5] = 100;
  for (const data of [wrongProfile, key.subarray(8), Buffer.alloc(131073), delta,
    Buffer.concat([key, delta]), Buffer.concat([key, Buffer.from('000001ffff', 'hex')])]) {
    assert.equal(stream.accept({ data, timestampMs: 0, sequence: 0 }), undefined);
  }
});
