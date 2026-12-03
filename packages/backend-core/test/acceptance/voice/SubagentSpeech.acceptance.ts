import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'mocha';
import { wavHeader } from '../../../src/core/infrastructure/services/voice/recordings/VoiceMessageClipExtractor.js';
import { subagentFixtureApiUrl } from '../../integration/subagents/support/backend/SubagentFixtureApiUrl.js';
import { generateFixture, wavePcm } from './fixtures/SyntheticSpeech.js';
import { VoiceSocketPeer } from './support/VoiceSocketPeer.js';

const suite = process.env.GAIA_RUN_SUBAGENT_SPEECH_ACCEPTANCE === 'true' ? describe : describe.skip;
const assignment = 'Please use two subagents to calculate seventeen times twenty-three and nineteen times seven separately, then wait for both and tell me both results.';

function record(value: unknown): Record<string, unknown> {
    assert(value && typeof value === 'object' && !Array.isArray(value));
    return value as Record<string, unknown>;
}

async function verifyRuns(base: string, token: string, parentId: string): Promise<string[]> {
    const get = async (path: string) => {
        const response = await fetch(subagentFixtureApiUrl(base, path), {
            redirect: 'error', headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000),
        });
        assert.equal(response.status, 200, 'Canonical Run inspection');
        return record(await response.json());
    };
    const parentPath = `/runs/${encodeURIComponent(parentId)}`;
    const parent = await get(parentPath);
    const response = await get(`${parentPath}/subagents`);
    assert.equal(parent.status, 'completed');
    assert(Array.isArray(response.subagents));
    const workers = response.subagents.map(record);
    assert.equal(workers.length, 2, 'Speech must create two real workers');

    for (const worker of workers) {
        assert.equal(worker.parentRunId, parentId);
        assert.equal(typeof worker.id, 'string');
        const history = await get(`/subagents/${encodeURIComponent(String(worker.id))}/runs`);
        assert(Array.isArray(history.runs) && history.runs.length > 0);
        assert(history.runs.map(record).every(child => child.status === 'completed'), 'Worker Runs must complete');
    }

    const result = await get(`${parentPath}/result`);
    const content = record(result.message).content;
    assert(Array.isArray(content));
    const text = content.map(record).filter(item => item.type === 'text').map(item => item.text).join(' ');
    assert(text.includes('391') && text.includes('133'), 'Canonical parent answer must include both correct results');
    return workers.map(worker => String(worker.id));
}

suite('Spoken subagent delegation through the SDK (real providers, disposable loopback backend)', function () {
    this.timeout(160000);

    it('accepts synthetic speech, executes two child Runs and returns parent audio', async () => {
        const base = process.env.GAIA_ACCEPTANCE_BASE_URL;
        const token = process.env.GAIA_ACCEPTANCE_ACCESS_TOKEN;
        const conversationId = process.env.GAIA_ACCEPTANCE_CONVERSATION_ID;
        const modelId = process.env.GAIA_ACCEPTANCE_VOICE_MODEL;
        assert(base && token && conversationId && modelId, 'Explicit disposable backend, token, conversation and speech model required');
        subagentFixtureApiUrl(base, '/runs');

        const directory = await mkdtemp(join(tmpdir(), 'gaia-subagent-speech-'));
        const input = join(directory, 'assignment.wav');
        await generateFixture(input, false, assignment);
        const deadline = Date.now() + 140000;
        const peer = new VoiceSocketPeer({ base, token, conversationId, modelId, voice: 'marin',
            origin: process.env.GAIA_ACCEPTANCE_ORIGIN, transport: 'websocket', supportsSubagents: true, syntheticKeepalive: true, deadline });

        try {
            await peer.connect();
            await peer.speak(wavePcm(await readFile(input)));
            await peer.wait(() => peer.events.some(event => event.type === 'voice.task.associated'), 'accepted spoken task', 45000);
            const association = peer.events.find(event => event.type === 'voice.task.associated')!;
            assert.equal(typeof association.payload.runId, 'string');
            const parentId = String(association.payload.runId);
            await peer.wait(() => peer.events.some(event => event.type === 'voice.task.result'
                && event.payload.runId === parentId), 'delegated task result', 100000);
            const resultIndex = peer.events.findIndex(event => event.type === 'voice.task.result' && event.payload.runId === parentId);
            await peer.wait(() => peer.events.slice(resultIndex).some(event => event.type === 'voice.audio.delta'), 'spoken parent result', 30000);
            await peer.waitForOutputQuiet(resultIndex);

            const workers = await verifyRuns(base, token, parentId);
            const output = Buffer.concat(peer.events.slice(resultIndex).filter(event => event.type === 'voice.audio.delta')
                .map(event => Buffer.from(String(event.payload.audio), 'base64')));
            assert(output.byteLength > 4800 && output.some(byte => byte !== 0), 'Result must contain non-silent returned PCM');
            await writeFile(join(directory, 'reply.wav'), Buffer.concat([wavHeader(output.byteLength), output]));
            await peer.end();
            const usageSeconds = Math.max(0, ...peer.events.filter(event => event.type === 'voice.session.usage')
                .map(event => Number(event.payload.seconds) || 0));
            console.info(JSON.stringify({ parentId, workers,
                sessionId: peer.session.sessionIdentity?.sessionId, outputBytes: output.byteLength, usageSeconds,
                evidence: 'synthetic spoken SDK input and returned audio; no physical microphone or browser playback', directory }));
        }
        finally {
            if (peer.session.ready)
                await peer.end().catch(() => undefined);
            await peer.disconnect();
            await writeFile(join(directory, 'events.json'), JSON.stringify(peer.events));
            console.info(`Synthetic speech evidence: ${directory}`);
        }
    });
});
