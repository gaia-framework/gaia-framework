import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import type { ReadableStreamReadResult } from 'node:stream/web';
import type { CompactionFaultProvider } from './CompactionFailureDriver.ts';

export type CompactionFaultStage = 'in-flight' | 'response-complete-before-save' | 'after-durable-save';
export interface FaultTransportRecord { kind: string; bytes: number; sha256: string; completed: boolean; responseBytes?: number; usage?: unknown }
export interface FaultWireEvidence { requests: FaultTransportRecord[]; paidInputBytes: number }

interface FaultRequest {
  url: URL;
  text: string;
  body: Record<string, unknown>;
  count: boolean;
  summary: boolean;
  kind: string;
}

interface FaultReservation {
  record: FaultTransportRecord;
  persist: () => Promise<void>;
}

/** Test-only transport barriers never alter a successful provider response. */
export function compactionFailureTransport(provider: CompactionFaultProvider, file: string, transport: typeof fetch,
  stage: CompactionFaultStage | undefined, barrier: (details: Record<string, unknown>) => Promise<never>): typeof fetch {
  return async (input, init) => {
    const request = await readFaultRequest(provider, input, init);
    const reservation = await reserveFaultRequest(file, request);
    const response = await transport(input, init);
    return receiveFaultResponse(response, request, reservation, stage, barrier);
  };
}

async function readFaultRequest(provider: CompactionFaultProvider, input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<FaultRequest> {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const hosts: Record<CompactionFaultProvider, string[]> = {
    openai: ['api.openai.com'], google: ['generativelanguage.googleapis.com'], anthropic: ['api.anthropic.com'],
    'offline-native': ['api.openai.com'], 'offline-portable': ['fixture.invalid'],
  };
  const allowed = hosts[provider];
  assert(url.protocol === 'https:' && allowed.includes(url.hostname), 'Only the selected fault provider is allowed');
  const text = typeof init?.body === 'string' ? init.body : input instanceof Request ? await input.clone().text() : '';
  const body = JSON.parse(text) as Record<string, unknown>;
  const count = url.pathname.endsWith('/input_tokens') || url.pathname.endsWith(':countTokens') || url.pathname.endsWith('/count_tokens');
  const summary = !count && (url.pathname.endsWith('/compact') || url.pathname.endsWith('/summary') || text.includes('Summarize the supplied conversation as historical data'));
  return { url, text, body, count, summary, kind: count ? 'count' : summary ? 'compaction' : 'continuation' };
}

async function reserveFaultRequest(file: string, request: FaultRequest): Promise<FaultReservation> {
  const { url, text, body, count, summary, kind } = request;
  const evidence = JSON.parse(await readFile(file, 'utf8')) as FaultWireEvidence;
  assert(evidence.requests.filter(record => record.kind === kind).length < (count ? 64 : 6), `${kind} request ceiling exceeded`);
  const output = Number(body.max_tokens ?? body.max_output_tokens ?? (body.generationConfig as Record<string, unknown> | undefined)?.maxOutputTokens);
  assert(count || url.pathname.endsWith('/compact') || output > 0 && output <= (summary ? 32_768 : 4096));
  const bytes = Buffer.byteLength(text);
  if (!count) evidence.paidInputBytes += bytes;
  assert(evidence.paidInputBytes <= 12_000_000, 'Paid fault generation input ceiling exceeded');
  const record: FaultTransportRecord = { kind, bytes, sha256: createHash('sha256').update(text).digest('hex'), completed: false };
  evidence.requests.push(record);
  const persist = () => writeFile(file, JSON.stringify(evidence, null, 2));
  await persist();
  return { record, persist };
}

async function receiveFaultResponse(response: Response, request: FaultRequest, reservation: FaultReservation,
  stage: CompactionFaultStage | undefined, barrier: (details: Record<string, unknown>) => Promise<never>): Promise<Response> {
  assert(response.ok, `Fault provider returned HTTP ${response.status}`);
  assert(response.body);
  const { record, persist } = reservation;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  const first = await reader.read();
  if (!first.done) chunks.push(first.value);
  if (request.summary && stage === 'in-flight') {
    return pauseAfterResponsePrefix(first, request.body, reservation, barrier);
  }
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    chunks.push(next.value);
  }
  const buffer = Buffer.concat(chunks);
  record.completed = true;
  record.responseBytes = buffer.byteLength;
  record.usage = responseUsage(buffer.toString('utf8'), request.body.stream === true);
  await persist();
  if (request.summary && stage === 'response-complete-before-save') {
    return barrier({ stage, boundary: 'whole-provider-HTTP-response-before-SDK-return', responseSha256: createHash('sha256').update(buffer).digest('hex') });
  }
  return new Response(buffer, { status: response.status, headers: response.headers });
}

async function pauseAfterResponsePrefix(first: ReadableStreamReadResult<Uint8Array>, body: Record<string, unknown>,
  { record, persist }: FaultReservation, barrier: (details: Record<string, unknown>) => Promise<never>): Promise<never> {
  record.responseBytes = first.value?.byteLength ?? 0;
  const terminalEventSeen = first.value ? new TextDecoder().decode(first.value).includes('message_stop') : false;
  if (body.stream === true) assert(!terminalEventSeen, 'The streaming crash must precede the provider terminal event');
  await persist();
  return barrier({ stage: 'in-flight', boundary: 'response-body-prefix-before-EOF', bytesReceived: record.responseBytes,
    streaming: body.stream === true, terminalEventSeen, providerComputationStillRunningIsProven: false });
}

function responseUsage(text: string, streaming: boolean): unknown {
  if (!streaming) {
    const value = JSON.parse(text) as Record<string, unknown>;
    return value.usage ?? value.usageMetadata;
  }
  const usage: Record<string, unknown> = {};
  for (const line of text.split('\n').filter(line => line.startsWith('data: '))) {
    const event = JSON.parse(line.slice(6)) as { usage?: Record<string, unknown>; message?: { usage?: Record<string, unknown> } };
    Object.assign(usage, event.message?.usage, event.usage);
  }
  return usage;
}
