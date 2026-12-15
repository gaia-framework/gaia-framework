import assert from 'node:assert/strict';
import type {
  VoiceSessionRecovery,
  VoiceTranscriptEntry,
} from '../../../../core-sdk/src/voice/VoiceModels.js';
import { acceptanceVoiceModelId } from '../voice/support/AcceptanceLiveModel.js';
import { VoiceSocketPeer } from '../voice/support/VoiceSocketPeer.js';
import { api, fixture } from './DisposableInsightsOwner.mjs';
import { verifyDateCall, verifyExchange } from './InsightsDateCall.mjs';

async function speak(peer: VoiceSocketPeer, pcm: Uint8Array, seen: Set<string>, turn: 1 | 2) {
  const start = peer.events.length;
  const before = peer.audioBytes;
  await peer.speak(pcm);
  // A backchannel ("Mm-hmm") can precede the actual question by a quiet interval.
  if (turn === 1) {
    await peer.wait(
      () =>
        peer.events.slice(start).some((e) => {
          if (!e.type.startsWith('conversation.entry.')) return false;
          const entry = e.payload.entry as VoiceTranscriptEntry;
          return entry.speaker === 'assistant' && /\bdo you mean\b/i.test(entry.text);
        }),
      'spoken day question',
      45000,
    );
  }
  await peer.waitForOutputQuiet(start);
  const bytes = peer.audioBytes - before;
  const sessionId = peer.session.sessionIdentity?.sessionId;
  assert.ok(sessionId);
  const { entries, tasks } = (await api('/voice/sessions/' + sessionId)) as VoiceSessionRecovery;
  assert.equal(tasks.length, 0, 'A clarification must not start a task');
  // Overlapping speech can put the assistant caption before the caller's final word.
  // Separate the exchanges using the previous quiet interval.
  const exchange = entries.filter((e) => !seen.has(e.id));
  for (const entry of exchange) seen.add(entry.id);
  const callers = exchange.filter((e) => e.speaker === 'user');
  assert.equal(callers.length, 1);
  const [caller] = callers;
  const reply = exchange
    .filter((e) => e.speaker === 'assistant')
    .map((e) => e.text.trim())
    .join(' ');
  verifyExchange(turn, bytes, caller.text, reply);
  return caller.messageId;
}

async function verifyCall(conversationId: string, first: Uint8Array, second: Uint8Array) {
  const peer = new VoiceSocketPeer({
    base: new URL(fixture.GAIA_INSIGHTS_FIXTURE_API).origin,
    token: fixture.GAIA_INSIGHTS_FIXTURE_TOKEN,
    conversationId,
    modelId: acceptanceVoiceModelId,
    transport: 'websocket',
    tools: [],
    syntheticKeepalive: true,
    deadline: Date.now() + 120000,
  });
  try {
    await peer.connect();
    const seen = new Set<string>();
    const statement = await speak(peer, first, seen, 1);
    const answer = await speak(peer, second, seen, 2);
    assert.ok(statement && answer && statement !== answer);
    return [statement, answer];
  } finally {
    try {
      if (peer.session.ready) await peer.end();
    } finally {
      await peer.disconnect();
    }
  }
}

await verifyDateCall(verifyCall);
