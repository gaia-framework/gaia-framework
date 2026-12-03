import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { beforeEach, afterEach, describe, it } from 'mocha';
import { createLmStudioFixtureServer } from '../../acceptance/kubernetes/fixtures/LmStudioFixture.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

function finalText(value: unknown): string {
    assert(isRecord(value) && Array.isArray(value.output));
    const message: unknown = value.output[0];
    assert(isRecord(message) && Array.isArray(message.content));
    const content: unknown = message.content[0];
    assert(isRecord(content) && typeof content.text === 'string');
    return content.text;
}

describe('Typed Kubernetes model fixture', () => {
    let server: Server;
    let base: string;
    beforeEach(async () => {
        server = createLmStudioFixtureServer();
        await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
        const address = server.address();
        assert(address && typeof address !== 'string');
        base = `http://127.0.0.1:${address.port}`;
    });
    afterEach(async () => {
        server.closeAllConnections();
        await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
    });
    async function post(body: unknown): Promise<Response> {
        return fetch(base + '/v1/responses', { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(2000) });
    }
    it('serves the Computer scenario through the Azure Responses deployment route', async () => {
        const input = [{ role: 'user', content: 'GAIA-K3S-QA 84116cf1-c896-42d7-92e0-f48c89feb2e3 714dcfd3-b117-49df-b0c2-931c79b61465' }];
        const response = await fetch(base + '/openai/v1/responses', {
            method: 'POST', body: JSON.stringify({ model: 'gaia-acceptance', input, stream: true }), signal: AbortSignal.timeout(2000),
        });
        assert.equal(response.status, 200);
        assert.match(await response.text(), /"name":"workspace_gui_run_start"/);
    });
    it('provides the healthy, tool-enabled loaded model catalog', async () => {
        const health = await fetch(base + '/health');
        assert.equal(health.status, 200);
        assert.deepEqual(await health.json(), { status: 'ok' });
        const response = await fetch(base + '/api/v1/models');
        const catalog: unknown = await response.json();
        assert(isRecord(catalog) && Array.isArray(catalog.models));
        const model: unknown = catalog.models[0];
        assert(isRecord(model) && isRecord(model.capabilities));
        assert.equal(model.key, 'gaia-acceptance');
        assert.equal(model.capabilities.trained_for_tool_use, true);
        assert.equal(model.capabilities.vision, true);
    });
    it('returns a grounded local agent tool before receiving the tool result', async () => {
        const response = await post({ input: '[gaia-route-local-agent]' });
        const body: unknown = await response.json();
        assert(isRecord(body) && Array.isArray(body.output));
        const call: unknown = body.output[0];
        assert(isRecord(call));
        assert.equal(call.type, 'function_call');
        assert.equal(call.name, 'local_agent_get_current_working_directory');
        assert.equal(call.arguments, '{}');
    });
    async function next(input: unknown) {
        const response = await post({ input });
        assert.equal(response.status, 200);
        const body: unknown = await response.json();
        assert(isRecord(body) && Array.isArray(body.output) && isRecord(body.output[0]));
        return body.output[0] as Record<string, unknown>;
    }
    const answer = (call: Record<string, unknown>, value: unknown) => [{
        type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(value),
    }];
    it('reads the owner marker before publishing identical bytes at an immutable artifact path', async () => {
        const owner = '84116cf1-c896-42d7-92e0-f48c89feb2e3';
        const nonce = '714DCFD3-B117-49DF-B0C2-931C79B61465';
        const runId = '534bbf49-56a6-4fce-b49f-be44157d4fcd';
        const marker = 'gaia-retained-' + nonce;
        const path = `artifacts/retained-${nonce}.txt`;
        const prompt = { role: 'user', content: `GAIA-K3S-FILE ${owner} ${nonce}` };
        const start = await next([prompt]);
        const write = await next([prompt, ...answer(start, { runId })]);
        assert.deepEqual(JSON.parse(String(write.arguments)), { runId, path: '/workspace/retained-marker.txt', content: marker });
        const read = await next(answer(write, { ok: true }));
        assert.equal(read.name, 'workspace_read_file');
        assert.equal((await post({ input: answer(read, { content: 'missing' }) })).status, 400);
        for (const result of [{ content: marker + '\nCORRUPTED' }, { content: marker.toLowerCase() }, { metadata: marker }]) {
            assert.equal((await post({ input: answer(read, result) })).status, 400);
        }
        const artifact = await next(answer(read, { content: marker }));
        assert.deepEqual(JSON.parse(String(artifact.arguments)), { runId, path: '/workspace/' + path, content: marker });
        const publish = await next(answer(artifact, { ok: true }));
        assert.equal(publish.name, 'workspace_artifacts_publish');
        assert.deepEqual(JSON.parse(String(publish.arguments)), { runId, artifacts: [{ path }] });
        const failure = { ok: false, error: { code: 'artifact_publish_failed', message: 'Storage unavailable' } };
        assert.equal((await post({ input: answer(publish, failure), stream: true })).status, 400);
        const finish = await next(answer(publish, { ok: true }));
        assert.equal(finish.name, 'workspace_run_finish');
        assert.deepEqual((await next(answer(finish, { status: 'finished' }))).content, [{ type: 'output_text', text: 'Retained marker: ' + marker }]);
    });
    it('uses the retained file returned by the selected workspace in a separate review', async () => {
        const owner = '84116cf1-c896-42d7-92e0-f48c89feb2e3';
        const nonce = 'bd24cfd3-b117-49df-b0c2-931c79b61465';
        const runId = '534bbf49-56a6-4fce-b49f-be44157d4fcd';
        const marker = 'gaia-retained-e2a40834-0dcf-45a9-b0fd-9097d066ef28';
        const missingWorkspace = await post({ input: [{ role: 'user', content: `GAIA-K3S-READ ${owner} ${nonce}` }] });
        assert.equal(missingWorkspace.status, 400);
        const read = await next([{ role: 'user', content: `GAIA-K3S-READ ${owner} ${nonce} ${runId}` }]);
        assert.equal(read.name, 'workspace_read_file');
        assert.deepEqual(JSON.parse(String(read.arguments)), { runId, path: '/workspace/retained-marker.txt' });
        const missing = await post({ input: answer(read, { content: 'a different file' }) });
        assert.equal(missing.status, 400);
        for (const result of [{ content: 'prefix ' + marker }, { content: marker + '\n' }, { content: 'corrupted', metadata: marker }]) {
            assert.equal((await post({ input: answer(read, result) })).status, 400);
        }
        const finish = await next(answer(read, { content: marker }));
        assert.equal(finish.name, 'workspace_run_finish');
        const done = await next(answer(finish, { status: 'finished' }));
        assert.deepEqual(done.content, [{ type: 'output_text', text: 'Retained marker: ' + marker }]);
    });
    it('finishes the original GUI workspace only after the review checkpoint returns', async () => {
        const owner = '84116cf1-c896-42d7-92e0-f48c89feb2e3';
        const nonce = '714dcfd3-b117-49df-b0c2-931c79b61465';
        const runId = '534bbf49-56a6-4fce-b49f-be44157d4fcd';
        let input: unknown[] = [{ role: 'user', content: `GAIA-K3S-QA ${owner} ${nonce}` }];
        const steps = ['workspace_gui_run_start', 'workspace_write_file', 'workspace_write_file',
            'workspace_gui_keypress', 'workspace_gui_type', 'workspace_gui_keypress',
            'approval_required_calculator', 'workspace_run_finish'];
        for (const [step, expected] of steps.entries()) {
            const body: unknown = await (await post({ input })).json();
            assert(isRecord(body) && Array.isArray(body.output));
            const call: unknown = body.output[0];
            assert(isRecord(call) && call.type === 'function_call' && typeof call.arguments === 'string');
            assert.equal(call.name, expected);
            const args: unknown = JSON.parse(call.arguments);
            assert(isRecord(args));
            if (step === 0) assert.equal(args.userId, owner);
            else if (expected !== 'approval_required_calculator') assert.equal(args.runId, runId);
            if (step === 1) assert.equal(args.content, 'gaia-retained-' + nonce);
            input = [{ type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(step === 0 ? { runId } : { ok: true }) }];
        }
        assert.equal(finalText(await (await post({ input })).json()), 'Desktop review finished.');
    });
    it('recognizes successful tool output without turning unrelated prose into an error', async () => {
        const response = await post({ input: ['[gaia-route-local-agent]', { type: 'function_call_output', output: JSON.stringify({ path: '/workspace' }) }] });
        assert.equal(finalText(await response.json()), 'GAIA routed local agent command completed.');
    });
    for (const [error, outcome] of [
        ['Error: user id is missing', 'missing_user'],
        ['Error: no local agent session', 'missing_session'],
        ['Error: no socket owner', 'missing_owner'],
        ['Error: permission denied', 'authorization'],
        ['No tool found', 'tool_registry'],
        ['Error: outcome_unknown', 'routing_unknown']
    ]) {
        it(`preserves ${outcome} routing/authorization failure classification`, async () => {
            const response = await post({ input: ['[gaia-route-local-agent]', { type: 'function_call_output', output: JSON.stringify({ error }) }] });
            assert.equal(finalText(await response.json()), `GAIA routed local agent command failed (${outcome}).`);
        });
    }
    it('emits ordered SSE deltas and a terminal response for bounded stream probes', async () => {
        const response = await post({ input: '[gaia-stream-benchmark:3]', stream: true });
        assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
        const events: unknown[] = (await response.text()).split('\n\n').filter(Boolean).map(line => JSON.parse(line.slice(6)) as unknown);
        assert.equal(events.length, 4);
        for (const event of events.slice(0, 3)) {
            assert(isRecord(event));
            assert.equal(event.type, 'response.output_text.delta');
            assert.equal(event.delta, 'x');
        }
        const terminal = events[3];
        assert(isRecord(terminal));
        assert.equal(terminal.type, 'response.completed');
        assert.equal(finalText(terminal.response), 'xxx');
    });
    it('rejects malformed/primitive JSON and unknown routes', async () => {
        const malformed = await fetch(base + '/v1/responses', { method: 'POST', body: '{invalid' });
        assert.equal(malformed.status, 400);
        assert.equal((await post(null)).status, 400);
        assert.equal((await fetch(base + '/unknown')).status, 404);
    });
});
