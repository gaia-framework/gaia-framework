import assert from 'node:assert/strict';
import { acceptanceVoiceModelId } from './support/AcceptanceLiveModel.ts';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { startSubagentBackendFixture } from '../../integration/subagents/support/backend/SubagentBackendFixture.ts';
import { openLongevitySqlite } from '../../integration/subagents/support/longevity/SubagentLongevitySqlite.ts';
import { generateFixture, wavePcm } from './fixtures/SyntheticSpeech.ts';
import { VoiceSocketPeer } from './support/VoiceSocketPeer.ts';
import type { RunLiveRequestBudget } from '../runs/RunLiveRequestBudget.ts';

const enabled = process.env.GAIA_RUN_UNIFIED_VOICE_END_CALL_QUALIFICATION === 'true';
const execute = promisify(execFile);
type Row = Record<string, unknown>;

(enabled ? describe : describe.skip)('Run accepted voice task after End Call (isolated real providers)', function() {
  this.timeout(600000);
  it('retains the same accepted parent and child and completes canonical results after ending one speech session', async () => {
    const root = fileURLToPath(new URL('../../../../../', import.meta.url));
    const expected = process.env.GAIA_UNIFIED_FROZEN_HEAD;

    assert(expected && /^[a-f0-9]{40}$/.test(expected));
    assert.equal((await execute('git', ['rev-parse', 'HEAD'], { cwd: root, windowsHide: true })).stdout.trim(), expected);
    assert.equal((await execute('git', ['status', '--porcelain'], { cwd: root, windowsHide: true })).stdout.trim(), '');
    const required = ['AZURE_FOUNDRY_PROJECT_ENDPOINT', 'AZURE_FOUNDRY_PROJECT_API_KEY', 'OPENAI_API_KEY'];

    assert(required.every(key => process.env[key]), 'Explicit Azure reasoning and OpenAI speech credentials required');
    const directory = await mkdtemp(join(tmpdir(), 'gaia-unified-end-call-'));
    const budgetPath = process.env.GAIA_UNIFIED_VOICE_BUDGET_PATH ?? join(directory, 'physical-requests.json');

    if (!process.env.GAIA_UNIFIED_VOICE_BUDGET_PATH)
      await writeFile(budgetPath, JSON.stringify({ limit: 32, physicalRequests: 0, reservedOutputTokens: 0 } satisfies RunLiveRequestBudget));

    const fixture = await startSubagentBackendFixture({
      profile: 'standalone',
      liveProvider: 'azure',
      model: 'azure/gpt-6.1-sol',
      startupTimeoutMs: 300000,
      preserveFailureArtifacts: true,
      modelRequestLimit: 32,
      providerEnvironment: {
        ...Object.fromEntries(required.slice(0, 2).map(key => [key, process.env[key]!])),
        AZURE_UNIFIED_QUALIFICATION_BUDGET_PATH: budgetPath,
        AZURE_ACCEPTANCE_DEFAULT_MAX_TOKENS: '4096',
      },
      liveVoice: { openaiApiKey: process.env.OPENAI_API_KEY!, sessionMs: 120000, profile: 'legacy-ws' },
    });
    const evidence: Row = {
      candidateHead: expected,
      result: 'running',
      fixtureDirectory: fixture.diagnosticsDirectory,
      budgetPath,
      maxSpeechSessionMs: 120000,
      physicalMicrophoneOrPlayback: false,
      billingVerified: false,
      voiceProfile: 'legacy-ws',
      clientAudioTransport: 'inline-pcm-websocket',
      startedAt: new Date().toISOString()
    };
    let peer: VoiceSocketPeer | undefined;
    let parentId: string | undefined;

    console.info('Run End Call qualification started:', JSON.stringify({ directory, fixtureDirectory: fixture.diagnosticsDirectory }));

    try {
      const login = await fetch(`${fixture.base}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-gaia-client': 'gaia-web' },
        body: JSON.stringify(fixture.credentials),
        signal: AbortSignal.timeout(15000)
      });

      assert.equal(login.status, 200);
      // Keep the disposable browser access token in memory; never persist auth headers.
      const cookie = login.headers.getSetCookie().map(value => value.split(';')[0])
        .find(value => value.startsWith('gaia_access=') || value.startsWith('__Host-gaia_access='));

      assert(cookie);
      const token = decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1));
      const conversation = await request('/conversations', {
        title: 'Disposable End Call qualification',
        model: 'azure/gpt-6.1-sol',
        delegation: { enabled: true },
        settings: { maxTokens: 4096 },
        instructions: 'For accepted background tasks use exactly one retained worker. Complete all accepted work even after the voice session ends. Keep results concise.'
      });
      const input = join(directory, 'accepted-task.wav');

      await generateFixture(input, false, 'Please start a background task now. Use exactly one subagent to calculate seventeen times twenty-three. Then ask that same worker to calculate nineteen times eleven. Wait for both results and report both products. I accept this task now.');
      peer = new VoiceSocketPeer({
        base: fixture.base,
        token,
        conversationId: String(conversation.id),
        modelId: acceptanceVoiceModelId,
        voice: 'marin',
        transport: 'websocket',
        supportsSubagents: true,
        syntheticKeepalive: true,
        deadline: Date.now() + 120000
      });
      await peer.connect();
      await peer.speak(wavePcm(await readFile(input)));
      await peer.wait(() => peer!.events.some(event => event.type === 'voice.task.associated'), 'accepted task association', 45000);
      const association = peer.events.find(event => event.type === 'voice.task.associated')!;

      parentId = String(association.payload.runId);
      assert.match(parentId, /^[a-f0-9-]{36}$/);
      const worker = await poll(async () => {
        const items = (await request(`/runs/${parentId}/subagents`)).subagents as Row[];

        return items?.find(item => item.currentRunId);
      }, value => !!value, 45000);

      assert(worker);
      const childId = String(worker.currentRunId);
      const before = await request(`/runs/${parentId}`);
      const childBefore = await request(`/runs/${childId}`);

      assert(!['completed', 'failed', 'cancelled'].includes(String(before.status)), 'Parent must still be active at End Call');
      assert(!['completed', 'failed', 'cancelled'].includes(String(childBefore.status)), 'Child must still be active at End Call');
      evidence.beforeEndCall = {
        parentId,
        childId,
        workerId: worker.id,
        parentStatus: before.status,
        childStatus: childBefore.status
      };
      const sessionId = peer.session.sessionIdentity?.sessionId;

      assert(sessionId);
      await peer.end();
      evidence.endedAt = new Date().toISOString();
      evidence.sessionId = sessionId;
      const terminal = await poll(() => request(`/runs/${parentId}`), run => ['completed', 'failed', 'cancelled'].includes(String(run.status)), 240000);

      assert.equal(terminal.status, 'completed');
      const histories = (await request(`/subagents/${worker.id}/runs`)).runs as Row[];

      assert.equal(histories.length, 2);
      assert(histories.some(run => run.id === childId));
      assert(histories.every(run => run.parentRunId === parentId && run.status === 'completed'));
      const result = await request(`/runs/${parentId}/result`);
      const text = JSON.stringify(result.message);

      assert(text.includes('391') && text.includes('209'));
      const parentExecution = await request(`/runs/${parentId}/execution`);
      const childExecution = await request(`/runs/${childId}/execution`);

      assert.equal((parentExecution.settings as Row).version, 1);
      assert.equal((childExecution.settings as Row).version, 1);
      assert(Number(parentExecution.consumedToolRounds) >= 3);
      const session = await request(`/voice/sessions/${sessionId}`);

      assert(JSON.stringify(session).includes(parentId), 'Accepted task retains the canonical Run link after End Call');
      const db = openLongevitySqlite(join(fixture.diagnosticsDirectory, 'candidate.sqlite'), { readonly: true, fileMustExist: true });

      try {
        const rows = db.prepare(`SELECT "runId", revision FROM run_continuations WHERE "runId" IN ('${parentId}', '${childId}')`).all();

        assert.equal(rows.length, 2, 'Both parent and child retain encrypted continuation records');
        evidence.continuations = rows;
      } finally {
        db.close();
      }

      evidence.afterEndCall = {
        parentId,
        childId,
        workerId: worker.id,
        children: histories.map(run => run.id),
        parentExecution,
        childExecution,
        result,
        session
      };
      evidence.result = 'passed';
    } catch (error) {
      evidence.result = 'failed';
      evidence.failure = error instanceof Error ? error.message : String(error);

      throw error;
    }
    finally {
      try {
        if (peer?.session.ready) await peer.end().catch(() => undefined);

        await peer?.disconnect();

        if (parentId) {
          try {
            const run = await request(`/runs/${parentId}`);

            if (!['completed', 'failed', 'cancelled'].includes(String(run.status))) await request(`/runs/${parentId}/cancel`, {});
          } catch (error) {
            evidence.cleanupFailure = error instanceof Error ? error.message : String(error);
          }
        }

        evidence.finishedAt = new Date().toISOString();
        evidence.transportBudget = JSON.parse(await readFile(budgetPath, 'utf8'));
        await writeFile(join(directory, 'voice-events.json'), JSON.stringify(peer?.events ?? []));
        await writeFile(join(directory, 'unified-end-call-evidence.json'), JSON.stringify(evidence, null, 2));
      } finally {
        await fixture.close({ preserveDirectory: true });
      }
    }

    async function request(route: string, body?: unknown): Promise<Row> {
      const reply = await fixture.request(route, body);

      assert.equal(reply.status, 200, JSON.stringify({ route, reply }));

      return reply.value;
    }
  });
});

async function poll<T>(read: () => Promise<T>, ready: (value: T) => boolean, durationMs: number): Promise<T> {
  const deadline = Date.now() + durationMs;

  while (Date.now() < deadline) {
    const value = await read();

    if (ready(value)) return value;

    await delay(100);
  }

  throw new Error('Bounded End Call qualification timed out');
}
