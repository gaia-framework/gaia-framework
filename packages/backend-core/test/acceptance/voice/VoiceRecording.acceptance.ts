import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, it } from 'mocha';
import { VoiceSocketPeer } from './support/VoiceSocketPeer.js';
import { decodeRecordingReceipts, verifyRecordingReceipts } from './support/RecordingReceipt.js';

const suite = process.env.GAIA_RUN_VOICE_RECORDING_ACCEPTANCE === 'true' ? describe : describe.skip;

suite('Voice recording receipt release contract (separate real-provider opt-in)', function () {
    this.timeout(150000);
    it('accepts consent, revokes recording and retains truthful terminal audio receipts', async () => {
        const base = process.env.GAIA_ACCEPTANCE_BASE_URL;
        const token = process.env.GAIA_ACCEPTANCE_ACCESS_TOKEN;
        const conversationId = process.env.GAIA_ACCEPTANCE_CONVERSATION_ID;
        const modelId = process.env.GAIA_ACCEPTANCE_VOICE_MODEL;
        const transport = process.env.GAIA_ACCEPTANCE_TRANSPORT ?? 'websocket';
        assert(base && token && conversationId && modelId, 'Explicit disposable backend, token, conversation and model required');
        assert(['http:', 'https:'].includes(new URL(base).protocol));
        assert(transport === 'websocket' || transport === 'webrtc');
        if (transport === 'webrtc')
            assert(typeof global.gc === 'function', 'RTC qualification requires --expose-gc');
        const deadline = Date.now() + 120000;
        const peer = new VoiceSocketPeer({ base, token, conversationId, modelId, transport, deadline, syntheticKeepalive: true });
        try {
            await peer.connect();
            const identity = peer.session.sessionIdentity;
            assert(identity);
            const enabledAfter = peer.events.length;
            peer.session.record(true);
            await peer.wait(() => peer.events.slice(enabledAfter).some(event => event.type === 'voice.recording.updated' && event.payload.fullCallActive === true), 'recording consent');
            await peer.session.text('Please say recording acceptance check complete.');
            await peer.waitForOutputQuiet();
            const revokedAfter = peer.events.length;
            peer.session.record(false);
            await peer.wait(() => peer.events.slice(revokedAfter).some(event => event.type === 'voice.recording.updated' && event.payload.fullCallActive === false), 'recording revocation');
            await peer.end();
            let finalized = false;
            while (Date.now() < deadline) {
                const url: URL = new URL('/api/v1/voice/sessions/' + encodeURIComponent(identity.sessionId) + '/recordings', base);
                const response: Response = await fetch(url, { headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(Math.min(5000, Math.max(1, deadline - Date.now()))) });
                assert.equal(response.status, 200, 'Same-session recordings response');
                const report = decodeRecordingReceipts(await response.json());
                const receipts = report.recordings;
                assert(receipts.every(row => row.sessionId === identity.sessionId), 'Recording session identity changed');
                if (report.status !== 'finalizing' && report.status !== 'active' && receipts.length > 0 && receipts.every(row => row.status !== 'finalizing')) {
                    verifyRecordingReceipts(report, identity.sessionId);
                    finalized = true;
                    break;
                }
                await delay(250);
            }
            assert(finalized, 'Terminal recording receipts deadline');
        }
        finally {
            if (peer.session.ready)
                await peer.end().catch(() => {
                });
            try {
                await peer.disconnect();
            }
            finally {
                if (transport === 'webrtc') {
                    const { disposeVoiceMediaRuntime } = await import('@gaia-framework/voice-media-runtime');
                    await disposeVoiceMediaRuntime();
                }
            }
        }
    });
});
