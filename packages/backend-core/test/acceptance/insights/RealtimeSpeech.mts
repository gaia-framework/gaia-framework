import type { PendingRunApproval } from '../../../../core-sdk/src/clients/RunsClient.js';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { fixture } from './DisposableInsightsOwner.mjs';

type Message = { id: string; role: string; content: { text?: string }[] };
type Frame = {
  type: string;
  contentItem?: { pendingApproval?: PendingRunApproval; status?: string; functionName?: string };
  delta?: string;
  message?: Message;
  entryStatus?: string;
};

// Send 24 kHz microphone frames through GAIA's authenticated Realtime route.
export async function realtimeSpeech(
  conversationId: string,
  clips: Uint8Array[],
  tools: { name: string }[],
  verify: (turn: number, bytes: number, caller: string, reply: string) => void,
  approveTracking?: (request: PendingRunApproval) => boolean,
  decisionType: 'approve' | 'reject' = 'approve',
) {
  const origin = new URL(fixture.GAIA_INSIGHTS_FIXTURE_API).origin;
  const url = new URL('/realtime', origin);
  url.protocol = 'ws:';
  url.searchParams.set('platform', 'openai');
  url.searchParams.set('conversationId', conversationId);
  const ws = new WebSocket(url, {
    headers: { authorization: 'Bearer ' + fixture.GAIA_INSIGHTS_FIXTURE_TOKEN, origin },
  });
  const events = new Set<string>();
  let decision: string | undefined;
  let confirmed = false;
  const messages = new Map<string, Message>();
  const output: Buffer[] = [];
  ws.on('error', () => events.add('error'));
  ws.on('message', (raw, binary) => {
    if (binary) {
      output.push(Buffer.from(raw as Buffer));
      return;
    }
    const envelope = JSON.parse(raw.toString()) as Frame & { data?: Frame };
    const frame = envelope.data?.type ? envelope.data : envelope;
    events.add(frame.type);
    if (approveTracking && frame.contentItem?.functionName === 'control_tracking') {
      const request = frame.contentItem.pendingApproval;
      if (
        request?.status === 'pending' &&
        !decision &&
        frame.contentItem.status === 'requires_approval' &&
        approveTracking(request)
      ) {
        decision = request.approvalRequestId;
        ws.send(
          JSON.stringify({
            type: 'realtime.tool_approval_decision',
            approvalRequestId: decision,
            decision: decisionType,
          }),
        );
      }
      if (decision && frame.contentItem.status === (decisionType === 'reject' ? 'rejected' : 'completed'))
        confirmed = true;
    }
    if (frame.type === 'response.output_audio.delta' && frame.delta) {
      output.push(Buffer.from(frame.delta, 'base64'));
    }
    if (
      frame.type === 'conversation.message.persisted' &&
      frame.message &&
      frame.entryStatus === 'completed'
    ) {
      messages.set(frame.message.id, frame.message);
    }
  });

  async function waitFor(ready: () => boolean) {
    const deadline = Date.now() + 45000;
    while (!ready() && Date.now() < deadline && ws.readyState === WebSocket.OPEN && !events.has('error')) {
      await delay(100);
    }
    assert.ok(ready(), 'Missing Realtime response. Events received ' + [...events].slice(-15).join(', '));
  }

  async function speak(pcm: Uint8Array, turn: number) {
    events.clear();
    output.length = 0;
    messages.clear();
    // Close the spoken turn with silence so server VAD can finish transcription.
    for (const block of [pcm, Buffer.alloc(2 * 48000)]) {
      for (let i = 0; i < block.length; i += 4800) {
        ws.send(block.subarray(i, i + 4800));
        await delay(100);
      }
    }
    await waitFor(
      () =>
        (!approveTracking || confirmed) &&
        events.has('response.done') &&
        messages.size >= 2 &&
        [...messages.values()].some((m) => m.role === 'assistant' && m.content.some((p) => p.text?.trim())),
    );
    if (!tools.length)
      assert.ok(!events.has('response.function_call_arguments.done'), 'Unexpected tool invocation');
    const words = (m: Message) =>
      m.content
        .map((part) => part.text ?? '')
        .join(' ')
        .trim();
    const saved = [...messages.values()];
    const callers = saved.filter((m) => m.role === 'user');
    assert.equal(callers.length, 1);
    const reply = saved
      .filter((m) => m.role === 'assistant')
      .map(words)
      .join(' ');
    const audio = Buffer.concat(output);
    assert.ok(
      audio.some((_, i) => i % 2 === 0 && Math.abs(audio.readInt16LE(i)) > 20),
      'Missing spoken audio',
    );
    verify(turn, audio.length, words(callers[0]), reply);
    return callers[0].id;
  }

  try {
    await once(ws, 'open', { signal: AbortSignal.timeout(15000) });
    ws.send(
      JSON.stringify({
        type: 'realtime.configure',
        payload: { useAudio: true, tools, model: 'gpt-realtime-2.1', voice: 'marin' },
      }),
    );
    await waitFor(() => events.has('realtime.configured'));
    const messages: string[] = [];
    for (const clip of clips) messages.push(await speak(clip, messages.length + 1));
    assert.equal(new Set(messages).size, clips.length);
    return messages;
  } finally {
    ws.close();
  }
}
