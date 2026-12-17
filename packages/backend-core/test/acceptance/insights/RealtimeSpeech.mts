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
  continuationId?: string;
  message?: Message;
  entryStatus?: string;
};

// Explicit profiles make provider changes intentional and keep the default
// route unchanged for other acceptance scenarios.
const profiles = new Map([
  ['openai', { platform: 'openai', model: 'gpt-realtime-2.1', voice: 'marin' }],
  ['azure', { platform: 'azure', model: 'gpt-realtime-2.1', voice: 'marin' }],
  ['vertex', { platform: 'vertex', model: 'gemini-3.8-live', voice: 'Kore' }],
  ['google', { platform: 'google', model: 'gemini-4-live', voice: 'Kore' }],
  ['google-3.8', { platform: 'google', model: 'gemini-3.8-live', voice: 'Kore' }],
  ['google-thinking', { platform: 'google', model: 'gemini-3.8-live-extended-thinking', voice: 'Kore' }],
  ['xai', { platform: 'xai', model: 'grok-voice-fast-1.0', voice: 'eve' }],
  ['xai-thinking', { platform: 'xai', model: 'grok-voice-think-fast-1.0', voice: 'eve' }],
]);

// Send 24 kHz microphone frames through GAIA's authenticated Realtime route.
export async function realtimeSpeech(
  conversationId: string,
  clips: Uint8Array[],
  tools: { name: string }[],
  verify: (turn: number, bytes: number, caller: string, reply: string, audio: Buffer) => void,
  approveTracking?: (request: PendingRunApproval) => boolean,
  decisionType: 'approve' | 'reject' = 'approve',
  expectedReply?: RegExp,
) {
  const origin = new URL(fixture.GAIA_INSIGHTS_FIXTURE_API).origin;
  const url = new URL('/realtime', origin);
  url.protocol = 'ws:';
  const name =
    process.argv.find((arg) => arg.startsWith('--profile='))?.slice('--profile='.length) ?? 'openai';
  const profile = profiles.get(name);
  assert(profile, 'Unknown Realtime acceptance profile.');
  const { platform, model, voice } = profile;
  console.log('Realtime profile', platform, model);
  url.searchParams.set('platform', platform);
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
    // A synthetic audio sink consumes each PCM packet immediately. Acknowledge
    // only the continuation ID issued by this connection (Grok Voice).
    if (frame.type === 'realtime.response.continuation.waiting_for_playback' && frame.continuationId) {
      ws.send(
        JSON.stringify({
          type: 'realtime.response.continuation.playback_completed',
          continuationId: frame.continuationId,
        }),
      );
    }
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
    for (let i = 0; i < pcm.length; i += 4800) {
      ws.send(pcm.subarray(i, i + 4800));
      await delay(100);
    }
    // Keep the synthetic microphone open while the provider detects the end of the turn.
    // Never replay the request or force an extra response.
    const silence = Buffer.alloc(4800);
    const frames = platform === 'azure' ? 60 : 20;
    for (let i = 0; i < frames && ws.readyState === WebSocket.OPEN && !events.has('error'); i++) {
      if (i >= 20 && (output.length || events.has('input_audio_buffer.speech_stopped'))) break;
      ws.send(silence);
      await delay(100);
    }
    await waitFor(
      () =>
        (!approveTracking || confirmed) &&
        events.has('response.done') &&
        messages.size >= 2 &&
        [...messages.values()].some(
          (m) =>
            m.role === 'assistant' &&
            m.content.some((p) => p.text?.trim() && (!expectedReply || expectedReply.test(p.text))),
        ),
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
    verify(turn, audio.length, words(callers[0]), reply, audio);
    return callers[0].id;
  }

  try {
    await once(ws, 'open', { signal: AbortSignal.timeout(15000) });
    ws.send(
      JSON.stringify({
        type: 'realtime.configure',
        payload: { useAudio: true, tools, model, voice },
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
