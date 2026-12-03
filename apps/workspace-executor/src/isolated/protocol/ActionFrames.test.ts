import assert from 'node:assert/strict';
import test from 'node:test';
import { ActionFrameDecoder, actionDigest, directory, encodeFrame, MAX_ACTION_FRAME_BYTES, parseExecute, parseWorkloadFrame } from './ActionFrames.js';

const request = {
  version: 1 as const, kind: 'execute' as const, binding: { workspaceId: 'workspace-one', generation: 1 },
  request: { id: 'command-one', action: 'exec', payload: { command: 'true' } }, workingDirectory: '.', unlimitedCommand: true
};

test('binds exact action identity, generation and directory without accepting environment/authority fields', () => {
  const frame = { ...request, digest: actionDigest(request) };
  assert.deepEqual(parseExecute(frame), frame);
  for (const value of [{ ...frame, env: { runToken: 'SECRET' } }, { ...frame, version: 2 },
  { ...frame, request: { ...frame.request, action: 'delete_file' } },
  { ...frame, binding: { ...frame.binding, generation: 2 } }, { ...frame, workingDirectory: '../private' }]) {
    assert.throws(() => parseExecute(value), /Invalid isolated/);
  }
  for (const path of ['/etc', '../state', 'a/../../state', 'a//b', 'a/./b', 'a\\b', 'a\u0000b']) assert.equal(directory(path), false);
});

test('bounds split frames and validates responses without echoing malicious data', () => {
  const decoder = new ActionFrameDecoder(), frames: unknown[] = [];
  const bytes = encodeFrame({ version: 1, kind: 'result', response: { id: 'one', action: 'exec', success: true }, workingDirectory: '.' });
  for (const byte of bytes) decoder.push(Buffer.from([byte]), value => frames.push(parseWorkloadFrame(value)));
  assert.equal(frames.length, 1);
  assert.throws(() => new ActionFrameDecoder().push(Buffer.alloc(MAX_ACTION_FRAME_BYTES), () => { }), /Invalid isolated/);
  assert.throws(() => new ActionFrameDecoder().push(Buffer.from('PRIVATE_MALICIOUS_CONTENT\n'), () => { }), error => error instanceof Error && !error.message.includes('PRIVATE_MALICIOUS_CONTENT'));
  assert.throws(() => parseWorkloadFrame({ version: 1, kind: 'result', response: { id: 'one', action: 'exec', success: true, credential: 'SECRET' }, workingDirectory: '.' }));
  assert.throws(() => parseWorkloadFrame({ version: 1, kind: 'output', id: 'one', stream: 'stdout', bytes: 'invalid%' }));
});

test('decodes large heavily fragmented responses without retaining a buffer object per tiny fragment', () => {
  const decoder = new ActionFrameDecoder(), payload = 'original'.repeat(16384);
  const wire = encodeFrame({ version: 1, kind: 'result', response: { id: 'one', action: 'read_file', success: true, payload }, workingDirectory: '.' });
  let received = 0;
  for (let offset = 0; offset < wire.length; offset += 3) decoder.push(wire.subarray(offset, offset + 3), value => {
    const frame = parseWorkloadFrame(value);
    assert.equal(frame.kind, 'result');
    if (frame.kind === 'result') assert.equal(frame.response.payload, payload);
    received++;
  });
  assert.equal(received, 1);
});
