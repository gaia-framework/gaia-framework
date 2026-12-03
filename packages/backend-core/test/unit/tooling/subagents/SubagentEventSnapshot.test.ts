import assert from 'node:assert/strict';
import { readSubagentEventSnapshot } from '../../../integration/subagents/support/diagnostics/SubagentEventSnapshot.ts';

describe('Live subagent event snapshots', () => {
  const encoder = new TextEncoder();

  it('returns at the recovery high-water mark and cancels an otherwise open stream', async () => {
    let cancelled = false;
    const frame = 'id: 5\nevent: message.intermediate.delta\ndata: {"text":"Maple"}\n\n';
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('retry: 3000\n\n' + frame));
      },
      cancel() {
        cancelled = true;
      },
    });
    const text = await readSubagentEventSnapshot(new Response(stream), 5);

    assert.equal(text, 'retry: 3000\n\n' + frame);
    assert.equal(cancelled, true);
  });

  it('assembles split CRLF frames and excludes events beyond the captured sequence', async () => {
    const first = 'id: 2\r\nevent: subagent.progress\r\ndata: {"name":"Cedar"}\r\n\r\n';
    const second = 'id: 3\r\nevent: message.intermediate.delta\r\ndata: {"text":"Cedar"}\r\n\r\n';
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const text = first + second + 'id: 4\r\nevent: later\r\ndata: {}\r\n\r\n';

        for (let index = 0; index < text.length; index += 7)
          controller.enqueue(encoder.encode(text.slice(index, index + 7)));
      }
    });

    assert.equal(await readSubagentEventSnapshot(new Response(stream), 3), first + second);
  });

  it('fails on early EOF, oversized data and deadline instead of accepting an incomplete snapshot', async () => {
    const closed = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      }
    });

    await assert.rejects(readSubagentEventSnapshot(new Response(closed), 2), /ended before snapshot/);
    const oversized = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('too large'));
      }
    });

    await assert.rejects(readSubagentEventSnapshot(new Response(oversized), 2, { maxBytes: 3 }), /byte limit/);
    const idle = new ReadableStream<Uint8Array>();

    await assert.rejects(readSubagentEventSnapshot(new Response(idle), 2, { timeoutMs: 10 }), /deadline exceeded/);
  });
});
