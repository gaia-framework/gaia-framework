import assert from 'node:assert/strict';
import { describe, it } from 'mocha';
import { VoiceSocketPeer, type VoicePeerSettings } from './support/VoiceSocketPeer.js';

const enabled = process.env.GAIA_RUN_VOICE_PROVIDER_ACCEPTANCE === 'true';
const suite = enabled ? describe : describe.skip;

suite('Voice session release contract (real provider, explicitly configured disposable backend)', function () {
    this.timeout(180000);
    it('acknowledges typed input, receives output, recovers the same session and ends cleanly', async () => {
        const base = process.env.GAIA_ACCEPTANCE_BASE_URL;
        const token = process.env.GAIA_ACCEPTANCE_ACCESS_TOKEN;
        const conversationId = process.env.GAIA_ACCEPTANCE_CONVERSATION_ID;
        const modelId = process.env.GAIA_ACCEPTANCE_VOICE_MODEL;
        const transport = process.env.GAIA_ACCEPTANCE_TRANSPORT ?? 'websocket';
        assert(base && token && conversationId && modelId, 'Explicit disposable backend, token, conversation and voice model are required');
        assert(['http:', 'https:'].includes(new URL(base).protocol));
        assert(transport === 'websocket' || transport === 'webrtc', 'Choose one supported transport per run');
        if (transport === 'webrtc')
            assert(typeof global.gc === 'function', 'Run RTC acceptance with --expose-gc');
        const settings = { base, token, conversationId, modelId, transport,
            deadline: Date.now() + 150000, syntheticKeepalive: true } satisfies VoicePeerSettings;
        const peers: VoiceSocketPeer[] = [];
        let cleanupFailures: unknown[];

        try {
            const first = new VoiceSocketPeer(settings);
            peers.push(first);
            await first.connect();
            const identity = first.session.sessionIdentity;
            assert(identity, 'Ready must bind a persisted session');
            await first.session.text('Please say acceptance check complete.');
            await first.waitForOutputQuiet();
            await first.disconnect();
            const recovered = new VoiceSocketPeer({ ...settings, recoverSessionId: identity.sessionId });
            peers.push(recovered);
            await recovered.connect();
            assert.equal(recovered.session.sessionIdentity?.sessionId, identity.sessionId, 'Recovery preserves session identity');
            assert((recovered.session.sessionIdentity?.epoch ?? 0) > identity.epoch, 'Recovery admits a fresh epoch');
            await recovered.session.text('Please say recovery check complete.');
            await recovered.waitForOutputQuiet();
            await recovered.end();
        }
        finally {
            const cleanup = await Promise.allSettled(peers.reverse().map(async (peer) => {
                try {
                    if (peer.session.ready)
                        await peer.end();
                }
                finally {
                    await peer.disconnect();
                }
            }));

            if (transport === 'webrtc') {
                cleanup.push(...await Promise.allSettled([
                    import('@gaia-framework/voice-media-runtime').then(runtime => runtime.disposeVoiceMediaRuntime())
                ]));
            }

            cleanupFailures = cleanup.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
        }

        if (cleanupFailures.length > 0)
            throw new AggregateError(cleanupFailures, 'Voice acceptance cleanup failed');
    });
});
