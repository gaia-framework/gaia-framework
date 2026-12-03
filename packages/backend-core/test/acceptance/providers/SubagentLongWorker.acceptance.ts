import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, it } from 'mocha';
import { subagentFixtureApiUrl } from '../../integration/subagents/support/backend/SubagentFixtureApiUrl.ts';
import { writePrivateUiMetadata } from '../../integration/subagents/support/ui/StartSubagentUiFixture.ts';

type Row = Record<string, unknown>;
type Request = (route: string, body?: unknown) => Promise<unknown>;
const model = 'azure/gpt-6.1-sol';
const enabled = process.env.GAIA_RUN_SUBAGENT_LONG_ACCEPTANCE === 'true';

(enabled ? describe : describe.skip)('Bounded Azure high long-worker workspace acceptance', function () {
  this.timeout(780_000);

  it('performs multiple verified workspace actions and follows up through the same retained worker', async () => {
    const metadataPath = process.env.GAIA_SUBAGENT_LONG_METADATA;
    assert(metadataPath, 'Explicit private long-worker fixture metadata is required');
    const metadata = row(JSON.parse(await readFile(metadataPath, 'utf8')));
    assert.equal(metadata.longReady, true);
    let client = rows(metadata.clients)[0];
    assert.equal(client.model, model);
    assert.equal(client.modelRequestLimit, 32);
    assert.equal(client.taskDeadlineMs, 720_000);
    const base = String(metadata.base);
    const request = await authenticatedRequest(metadata);
    client = await prepareConversation(metadata, client, request);
    const marker = `long-worker-${randomUUID()}`;
    const startedAt = Date.now();
    let parentId: string | undefined;
    let terminal = false;

    try {
      const started = row(await request('/runs', {
        conversationId: client.conversationId, model, settings: { reasoningEffort: 'high', maxTokens: 4096 },
        tools: [{ name: 'workspace' }], providerStreamingEnabled: true,
        content: [{ type: 'text', text: assignment(marker) }],
      }));
      parentId = String(started.runId);
      assert.match(parentId, /^[0-9a-f-]{36}$/i);
      client.parentRunId = parentId;
      client.acceptanceMarker = marker;
      metadata.clients = [client];
      await writePrivateUiMetadata(metadataPath, JSON.stringify(metadata, null, 2));
      console.info(JSON.stringify({ case: 'long-worker-started', parentId, conversationId: client.conversationId }));

      await requireCompleted(request, parentId, startedAt + 720_000);
      terminal = true;
      const workers = rows(row(await request(`/runs/${parentId}/subagents`)).subagents);
      assert.equal(workers.length, 1);
      const worker = workers[0];
      assert.equal(worker.model, model);
      const history = rows(row(await request(`/subagents/${worker.id}/runs`)).runs);
      assert.equal(history.length, 2, 'The retained worker must receive exactly one follow-up');
      assert(history.every(run => run.status === 'completed'));
      const followUp = JSON.stringify(await request(`/runs/${history[1].id}/result`));
      assert(followUp.includes(marker), 'Follow-up must recall its earlier marker');
      const transcript = await request(`/conversations/${worker.conversationId}/messages?includeIntermediate=true`);
      const actions = toolActions(transcript);
      for (const name of ['workspace_run_start', 'workspace_write_file', 'workspace_exec', 'workspace_read_file', 'workspace_artifacts_publish', 'workspace_run_finish']) {
        assert(actions.filter(action => action.name === name && action.status === 'completed').length >= 2, `Both assignments must complete ${name}`);
      }
      assert(actions.filter(action => action.name === 'workspace_exec' && action.status === 'completed').length >= 4,
        'Each assignment must execute the program and independently verify it');
      assertWorkspaceCleanup(transcript);
      assertFollowUpOmitsMarker(transcript, marker);
      const artifacts = await verifyArtifacts(request, base, marker);
      const parentResult = JSON.stringify(await request(`/runs/${parentId}/result`));
      assert(parentResult.includes(marker) && parentResult.includes('5800'));
      console.info(JSON.stringify({ case: 'long-worker', parentId, workerId: worker.id,
        childRunIds: history.map(run => run.id), elapsedMs: Date.now() - startedAt,
        completedToolActions: actions.filter(action => action.status === 'completed').map(action => action.name),
        artifacts, result: 'passed', billingVerified: false }));
    } finally {
      if (parentId && !terminal) await request(`/runs/${parentId}/cancel`, {});
    }
  });
});

function assignment(marker: string): string {
  return 'Use exactly one subagent for this two-assignment audit. The parent must not run workspace tools. '
    + 'The worker must give short visible progress updates for preparation, calculation, verification, publication and cleanup. '
    + `First assignment: remember the marker ${marker}. Start an ephemeral workspace. Use workspace_write_file to write a Python standard-library program. `
    + 'The program creates a CSV with 24 rows indexed 1 through 24, with quantity=i and unit_price=i+3; reads that CSV, computes rowCount and total quantity*unit_price; '
    + `and writes /workspace/artifacts/report-${marker}.json with exactly the fields marker,rowCount,total. `
    + 'Use python3 (the image has no python alias) in both workspace_exec calls: run the program, then independently verify every row and the aggregate. '
    + 'Read the report with workspace_read_file, publish it with workspace_artifacts_publish, then finish the workspace with workspace_run_finish. '
    + 'Return the marker, rowCount,total and published mediaId. Do not install packages, use the network, or ask another worker. '
    + 'Parent: wait for this assignment. Then send the SAME worker exactly this follow-up, without restating its marker: '
    + '"Using your retained context, start a fresh workspace and write a Python program that reconstructs the earlier 24-row dataset and independently checks its total. '
    + 'Use python3 (there is no python alias) to run and independently verify it with two workspace_exec calls. Write /workspace/artifacts/verification-ORIGINAL_MARKER.json using the original marker in the filename, '
    + 'with fields marker,rowCount,total,verified (true). Read it, publish it, finish the fresh workspace, and report the original marker and mediaId." '
    + 'Wait again, then report both artifacts and the audit total. Each assignment must use start,write,exec,read,publish and finish tools. Keep each visible update and final reply concise.';
}

async function prepareConversation(metadata: Row, client: Row, request: Request): Promise<Row> {
  if (!client.parentRunId) return client;

  assert.equal(process.env.GAIA_SUBAGENT_LONG_RETRY, 'true', 'Repeating this paid scenario requires explicit bounded retry opt-in');
  const conversation = row(await request('/conversations', {
    title: 'Azure long worker workspace acceptance — explicit retry', model, delegation: { enabled: true },
    settings: { reasoningEffort: 'high', maxTokens: 4096 },
    instructions: 'Use exactly one worker for the requested workspace analysis. Keep visible progress concise. Preserve the same worker for follow-up tasks. Do not run workspace actions in the parent.',
  }));
  metadata.previousLongAttempts = [...rows(metadata.previousLongAttempts ?? []), client];

  return { ...client, conversationId: conversation.id, parentRunId: undefined, acceptanceMarker: undefined,
    evidence: 'explicit bounded retry; previous conversation and evidence retained' };
}

async function authenticatedRequest(metadata: Row): Promise<Request> {
  const base = String(metadata.base);
  const login = await fetch(subagentFixtureApiUrl(base, '/auth/login'), {
    method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', 'x-gaia-client': 'gaia-web' },
    body: JSON.stringify(metadata.credentials), signal: AbortSignal.timeout(15_000),
  });
  assert.equal(login.status, 200, 'Disposable owner login');
  const authentication = row(await login.json());
  const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');

  return async (route, body) => {
    const response = await fetch(subagentFixtureApiUrl(base, route), {
      method: body === undefined ? 'GET' : 'POST', redirect: 'error',
      headers: { cookie, origin: String(metadata.frontend), 'Content-Type': 'application/json',
        'x-gaia-client': 'gaia-web', 'x-gaia-csrf': String(authentication.csrfToken) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000),
    });
    assert([200, 202].includes(response.status), `Candidate ${route.split('?')[0]} returned HTTP${response.status}`);

    const decoded: unknown = await response.json();
    return decoded;
  };
}

async function requireCompleted(request: Request, runId: string, deadline: number): Promise<void> {
  while (Date.now() < deadline) {
    const run = row(await request(`/runs/${runId}`));
    if (['completed', 'failed', 'cancelled'].includes(String(run.status))) {
      const errorCode = typeof run.errorCode === 'string' ? run.errorCode : '';
      assert.equal(run.status, 'completed', `Run terminated with ${run.status}/${errorCode}`);
      return;
    }

    await delay(1000);
  }

  assert.fail('The bounded 12-minute long-worker deadline expired');
}

async function verifyArtifacts(request: Request, base: string, marker: string): Promise<Row[]> {
  const media = rows(row(await request('/media?origin=workspace_artifact')).items);
  const verified: Row[] = [];

  for (const prefix of ['report', 'verification']) {
    const artifact = media.find(item => item.fileName === `${prefix}-${marker}.json`);
    assert(artifact && typeof artifact.signedUrl === 'string', 'Both owner-scoped workspace artifacts must exist');
    const url = new URL(artifact.signedUrl);
    assert.equal(url.origin, new URL(base).origin);
    assert(url.pathname.startsWith('/api/v1/'));
    const download = await fetch(subagentFixtureApiUrl(base, url.pathname.slice('/api/v1'.length) + url.search), {
      redirect: 'error', signal: AbortSignal.timeout(15_000),
    });
    assert.equal(download.status, 200);
    const bytes = Buffer.from(await download.arrayBuffer());
    const content = row(JSON.parse(bytes.toString('utf8')));
    assert.equal(content.marker, marker);
    assert.equal(content.rowCount, 24);
    assert.equal(content.total, 5800);
    if (prefix === 'verification') assert.equal(content.verified, true);
    verified.push({ mediaId: artifact.id, fileName: artifact.fileName, bytes: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex') });
  }

  return verified;
}

function assertFollowUpOmitsMarker(value: unknown, marker: string): void {
  const userMessages = rows(value).filter(item => item.role === 'user');
  assert.equal(userMessages.length, 2, 'The worker must retain its initial assignment and exactly one follow-up');
  const followUp = JSON.stringify(userMessages[1].content);
  assert(followUp && !followUp.includes(marker), 'Parent follow-up must not repeat the marker');
}

function assertWorkspaceCleanup(value: unknown): void {
  const finishes = objects(value).filter(item => item.type === 'tool_invocation' && item.functionName === 'workspace_run_finish');
  assert.equal(finishes.length, 2);

  for (const finish of finishes) {
    const result = row(row(finish.displayResult).value);
    assert.equal(result.status, 'completed', 'Both workspaces must finish successfully');
  }
}

function toolActions(value: unknown): Array<{ name: string; status: string }> {
  return objects(value).filter(item => item.type === 'tool_invocation')
    .map(item => ({ name: String(item.functionName), status: String(item.status) }));
}

function objects(value: unknown): Row[] {
  if (Array.isArray(value)) return value.flatMap(objects);
  if (!value || typeof value !== 'object') return [];
  const item = value as Row;

  return [item, ...Object.values(item).flatMap(objects)];
}

function row(value: unknown): Row {
  assert(value && typeof value === 'object' && !Array.isArray(value));
  return value as Row;
}

function rows(value: unknown): Row[] {
  assert(Array.isArray(value));
  return value.map(row);
}
