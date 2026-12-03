import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import type { startSubagentBackendFixture } from '../backend/SubagentBackendFixture.ts';

export const retainedProgressFrontend = 'http://localhost:5396';

/** Real candidate HTTP, deterministic provider, and retained history for native/browser inspection. */
export async function prepareRetainedProgressClient(fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>) {
  const conversation = await fixture.request('/conversations', {
    title: 'Retained worker progress across tasks',
    model: 'subagent-fixture/progress',
    delegation: { enabled: true },
  });

  assert.equal(conversation.status, 200);
  const conversationId = String(conversation.value.id);
  const parentRunIds: string[] = [];

  for (const model of ['subagent-fixture/progress', 'subagent-fixture/reuse']) {
    const started = await fixture.request('/runs', {
      conversationId,
      model,
      tools: [],
      providerStreamingEnabled: true,
      content: [{
        type: 'text',
        text: model.endsWith('/progress')
          ? 'Investigate database authentication and keep me informed.' : 'Ask the same worker to recall its previous findings.'
      }]
    });

    assert.equal(started.status, 202);
    const runId = String(started.value.runId);

    parentRunIds.push(runId);
    await waitForCompleted(fixture, runId);
  }

  const updated = await fixture.request(`/conversations/${conversationId}/model`, { model: 'subagent-fixture/reuse' }, 'PATCH');

  assert.equal(updated.status, 200);
  const workers = (await fixture.request(`/runs/${parentRunIds[1]}/subagents`)).value.subagents as Array<Record<string, unknown>>;

  assert.equal(workers.length, 1);
  const voice = await fixture.admitVoiceRun(conversationId, true);

  parentRunIds.push(voice.runId);
  await waitForCompleted(fixture, voice.runId);
  const result = await fixture.request(`/runs/${voice.runId}/result`);

  assert.equal(result.status, 200);
  const message = result.value.message as { voice?: { kind?: string }; content?: Array<{ type?: string; contentItemId?: string; text?: string }> };

  assert.equal(message.voice?.kind, 'task_result');
  assert(message.content?.some(item => item.type === 'intermediate_text'
    && item.contentItemId?.startsWith('subagent_update_') && item.text?.trim()));
  const saved = await fixture.request(`/voice/sessions/${voice.sessionId}`);

  assert.equal(saved.status, 200);
  const tasks = saved.value.tasks as Array<Record<string, unknown>>;

  assert(tasks.some(task => task.taskId === voice.taskId && task.runId === voice.runId));
  const voiceWorkers = (await fixture.request(`/runs/${voice.runId}/subagents`)).value.subagents as Array<Record<string, unknown>>;

  assert.deepEqual(voiceWorkers.map(worker => worker.id), workers.map(worker => worker.id));

  return {
    client: 'retained-progress',
    conversationId,
    parentRunIds,
    workerId: workers[0].id,
    sessionId: voice.sessionId,
    taskId: voice.taskId,
    voiceParentRunId: voice.runId,
    evidence: 'Actual isolated API and retained worker history; deterministic provider, no vendor inference or audio.'
  };
}

async function waitForCompleted(fixture: Awaited<ReturnType<typeof startSubagentBackendFixture>>, runId: string): Promise<void> {
  const deadline = Date.now() + 90_000;

  while (true) {
    const run = (await fixture.request(`/runs/${runId}`)).value;

    if (['completed', 'failed', 'cancelled'].includes(String(run.status))) {
      assert.equal(run.status, 'completed', fixture.diagnostics());

      return;
    }

    assert(Date.now() < deadline, fixture.diagnostics());
    await delay(250);
  }
}
