import assert from 'node:assert/strict';
import test from 'node:test';
import { Frames, type Packet } from './DapChannel.js';

function frame(value: Packet) {
  const json = JSON.stringify(value);
  return Buffer.from('Content-Length: ' + Buffer.byteLength(json) + '\r\n\r\n' + json);
}

test('decodes mixed browser frames across byte, header and payload boundaries', () => {
  const packet: Packet = {
    seq: 1,
    type: 'response',
    body: { page: 'café 🌱', jpeg: 'x'.repeat(480_000) },
  };
  const next: Packet = { seq: 2, type: 'event', event: 'continued' };
  const first = frame(packet);
  const last = frame(next);
  const bytes = Buffer.concat([first, last]);
  for (const size of [1024, 8191, 65536, first.length, first.length + 3, bytes.length]) {
    const decoder = new Frames();
    const result: Packet[] = [];
    for (let i = 0; i < bytes.length; i += size) {
      decoder.consume(bytes.subarray(i, i + size), (record) => result.push(record));
    }
    assert.deepEqual(result, [packet, next]);
  }
  const decoder = new Frames();
  const result: Packet[] = [];
  for (const byte of last) decoder.consume(Buffer.from([byte]), (record) => result.push(record));
  assert.deepEqual(result, [next]);
});

test('checks DAP length before allocating the frame body', () => {
  for (const length of ['invalid', '0', '1', '2097153']) {
    const header = Buffer.from('Content-Length: ' + length + '\r\n\r\n');
    assert.throws(() => new Frames().consume(header, () => assert.fail('Unexpected data')), /Invalid length/);
  }
  assert.throws(
    () => new Frames().consume(Buffer.alloc(1028), () => assert.fail('Unexpected data')),
    /Invalid header/,
  );
});
