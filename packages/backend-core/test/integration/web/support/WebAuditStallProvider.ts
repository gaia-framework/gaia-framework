import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

export type WebAuditStallMode = 'success' | 'timeout200' | 'timeout400' | 'cancel200' | 'cancel400';
export const WEB_AUDIT_STALL_ANSWER = 'The fixture page documents a reliable offline audit test.';
export const WEB_AUDIT_STALL_DRAFT = 'PRIVATE_UNVERIFIED_AUDIT_DRAFT';

interface HeldAudit {
  response: ServerResponse;
  remaining: string;
  heartbeat: ReturnType<typeof setInterval>;
}

function record(value: unknown): Record<string, unknown> {
  assert(value && typeof value === 'object' && !Array.isArray(value), 'Expected a fixture JSON object');

  return value as Record<string, unknown>;
}

function rows(value: unknown): Record<string, unknown>[] {
  assert(Array.isArray(value), 'Expected fixture JSON rows');

  return value.map(record);
}

function text(value: unknown): string {
  assert.equal(typeof value, 'string');

  return value as string;
}

function reviewPayload(request: Record<string, unknown>): Record<string, unknown> {
  const messages = rows(request.input);
  const user = [...messages].reverse().find(item => item.role === 'user');

  assert(user, 'Expected the private review input');

  const content = rows(user.content).map(item => typeof item.text === 'string' ? item.text : '').join('');

  return record(JSON.parse(content));
}

function synthesis(request: Record<string, unknown>) {
  const payload = reviewPayload(request);
  const evidence = rows(payload.evidence).find(item => typeof item.content === 'string' && item.content.includes(WEB_AUDIT_STALL_ANSWER));

  assert(evidence, 'Synthesis must use the actual opened passage');

  return { decision: {
      kind: 'final', answer: WEB_AUDIT_STALL_ANSWER, citations: [{ sourceRef: text(evidence.sourceRef) }],
      requestEvidence: Object.fromEntries(rows(payload.requestSpans).map(span => [text(span.requestSpanId), 'other'])),
    } };
}

function audit(request: Record<string, unknown>) {
  const payload = reviewPayload(request);
  const drafts = rows(payload.draftSpans);
  const evidence = rows(payload.evidenceSpans);
  const claims = Object.fromEntries(drafts.map(span => {
    const claim = text(span.text).trim();
    const witness = evidence.find(item => text(item.text).includes(claim));

    assert(witness, 'Every retained draft must match a shown passage');

    return [text(span.id), { keep: true, evidenceSpanId: text(witness.id), support: 'supported', publication: null,
      basis: { note: 'The complete fixture claim appears in the selected shown passage.' } }];
  }));

  return { decision: { kind: 'answer', stop: null, assessment: {
        claims,
        requests: Object.fromEntries(rows(payload.requestSpans).map(span => [text(span.requestSpanId), {
          status: 'addressed', draftSpanIds: drafts.map(item => text(item.id)), basis: 'The retained passage answers the fixture request.',
        }])),
      } } };
}

function responseBody(request: Record<string, unknown>, output: readonly object[]) {
  return { id: `resp_${randomUUID()}`, object: 'response', created_at: 1, status: 'completed',
    model: text(request.model), output, error: null, incomplete_details: null,
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
}

function outputText(value: unknown) {
  return [{ id: `msg_${randomUUID()}`, type: 'message', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: typeof value === 'string' ? value : JSON.stringify(value), annotations: [] }] }];
}

function schemaName(request: Record<string, unknown>): string | undefined {
  if (!request.text) return undefined;

  const format = record(request.text).format;

  return format ? text(record(format).name) : undefined;
}

async function readRequest(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let bytes = 0;

  for await (const chunk of request) {
    const part = Buffer.from(chunk);

    bytes += part.byteLength;

    assert(bytes <= 500_000, 'Fixture request is bounded');
    chunks.push(part);
  }

  return record(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}

function send(response: ServerResponse, value: unknown) {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify(value));
}

/** Real native HTTP transport with deterministic provider data and no vendor dispatch. */
export async function startWebAuditStallProvider() {
  const held = new Set<HeldAudit>();
  const successTimers = new Set<ReturnType<typeof setTimeout>>();
  let closing: Promise<void> | undefined;
  const server = createServer((request, response) => {
    response.on('error', () => { /* Late writes to an interrupted owned connection are expected. */ });
    void dispatch(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500, { 'content-type': 'application/json' });

      response.end('{"error":{"message":"Offline audit fixture rejected the request"}}');
    });
  });
  const provider = {
    base: '', mode: 'success' as WebAuditStallMode,
    auditRequests: 0, extractionRequests: 0, modelRequests: 0, lateAttempts: 0, closedAudits: 0,
    releaseAudit() {
      for (const item of held) {
        held.delete(item);
        clearInterval(item.heartbeat);
        provider.lateAttempts++;
        item.response.end(item.remaining);
      }
    },
    close(): Promise<void> {
      closing ??= closeProvider();

      return closing;
    },
  };

  async function closeProvider(): Promise<void> {
    for (const item of held) {
      clearInterval(item.heartbeat);
      item.response.destroy();
    }

    held.clear();

    for (const timer of successTimers) clearTimeout(timer);

    successTimers.clear();
    server.closeAllConnections();

    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }

  async function dispatch(request: IncomingMessage, response: ServerResponse) {
    assert.equal(request.method, 'POST');

    const body = await readRequest(request);

    if (request.url === '/extract') {
      provider.extractionRequests++;

      assert.deepEqual(body.urls, ['https://example.com/']);
      send(response, { results: [{ url: 'https://example.com/', raw_content: WEB_AUDIT_STALL_ANSWER }], failed_results: [] });

      return;
    }

    if (request.url === '/v1/responses/input_tokens') {
      assert.ok(Array.isArray(body.input));
      send(response, { object: 'response.input_tokens', input_tokens: 256 });
      return;
    }

    assert.equal(request.url, '/v1/responses');
    assert.notEqual(body.stream, true, 'This fixture exercises the non-streaming audit transport');
    provider.modelRequests++;

    const name = schemaName(body);

    if (name === 'web_answer_audit') {
      provider.auditRequests++;
      response.once('close', () => { provider.closedAudits++; });

      const completed = responseBody(body, outputText(audit(body)));

      if (provider.mode === 'success') {
        const encoded = JSON.stringify(completed);

        response.writeHead(200, { 'content-type': 'application/json' });
        response.flushHeaders();
        response.write(encoded.slice(0, 1));

        const timer = setTimeout(() => {
          successTimers.delete(timer);
          response.end(encoded.slice(1));
        }, 100);

        successTimers.add(timer);
        response.once('close', () => {
          clearTimeout(timer);
          successTimers.delete(timer);
        });

        return;
      }

      const status = provider.mode.endsWith('400') ? 400 : 200;
      const encoded = JSON.stringify(status === 400 ? { error: { message: 'Fixture audit error body', code: 'fixture_audit_stall' } } : completed);

      response.writeHead(status, { 'content-type': 'application/json' });
      response.flushHeaders();
      response.write(encoded.slice(0, 1));

      const heartbeat = setInterval(() => response.write(' '), 200);
      const item = { response, remaining: encoded.slice(1), heartbeat };

      held.add(item);
      response.once('close', () => clearInterval(heartbeat));

      return;
    }

    if (name === 'web_answer_review') {
      send(response, responseBody(body, outputText(synthesis(body))));

      return;
    }

    const hasToolOutput = rows(body.input).some(item => item.type === 'function_call_output');
    const output = hasToolOutput ? outputText(WEB_AUDIT_STALL_DRAFT) : [{
      id: `fc_${randomUUID()}`, type: 'function_call', call_id: `call_${randomUUID()}`, name: 'web_open',
      arguments: JSON.stringify({ url: 'https://example.com/' }), status: 'completed',
    }];

    send(response, responseBody(body, output));
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();

  assert(address && typeof address !== 'string');
  provider.base = `http://127.0.0.1:${address.port}`;

  return provider;
}
