import 'reflect-metadata';
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import OpenAI from 'openai';
import { isSubagentTool } from '../../../../src/core/domain/models/subagents/DelegationSettings.js';
import { z } from 'zod';
import { synthesizeOpenAIReceipt } from '../../../../src/core/infrastructure/ai/llm/providers/openai/live/OpenAILiveReceiptPlayback.js';
import { OpenAILiveRtcConnection } from '../../../../src/core/infrastructure/ai/llm/providers/openai/live/OpenAILiveRtcConnection.js';
// The ordinary worker entrypoint never reads a benchmark manifest or contacts a test gateway.
const directory = process.env.GAIA_DELEGATION_COMPARISON;
assert(directory && process.env.GAIA_SUBAGENT_FIXTURE_PROCESS === 'true' && process.connected);
const { runVoiceMediaProcess } = await import(new URL('../../../../build/src/infrastructure/workers/voice/runVoiceMediaProcess.js', import.meta.url).href) as typeof import('../../../../src/infrastructure/workers/voice/runVoiceMediaProcess.js');
await runVoiceMediaProcess(undefined, (input, peer, receive) => {
  const session = input.session;
  assert(session);
  const mode = session.delegationMode ?? 'client';
  const client = new OpenAI({ maxRetries: 0, fetch: async (request, init) => {
    const started = Date.now();
    const url = new URL(request instanceof Request ? request.url : String(request));
    const response = await fetch(request, init);
    if (url.pathname === '/v1/audio/transcriptions') {
      const form = init?.body instanceof FormData ? init.body : undefined;
      const file = form?.get('file');
      const at = Date.now();
      const pcm = file instanceof Blob ? Buffer.from(await file.arrayBuffer()).subarray(44) : undefined;
      const heard = response.ok ? z.object({ text: z.string() }).parse(await response.clone().json()).text : undefined;
      appendFileSync(join(directory, 'comparison-readback-timing.jsonl'), JSON.stringify({
        conversationId: session.conversationId, stage: 'verification', model: form?.get('model'), started, at,
        status: response.status, heard, pcmHash: pcm && createHash('sha256').update(pcm).digest('hex'),
        wavBytes: file instanceof Blob ? file.size : undefined
      }) + '\n');
    }

    return response;
  } });
  const selected = new Set(session.tools?.map(tool => tool.name));
  const hosted = input.responsesPlan?.functions.map(fn => fn.name);
  appendFileSync(join(directory, 'comparison-worker.jsonl'), JSON.stringify({
    mode, pid: process.pid, conversationId: session.conversationId, epoch: session.epoch, sessionId: session.sessionId,
    model: input.model, voice: input.voice, functions: [...selected], hosted,
    savedGuidance: session.voiceInstructions ?? '', hasGuidance: Boolean(session.voiceInstructions && input.instructions.includes(session.voiceInstructions))
  }) + '\n');
  assert.equal(!!input.responsesPlan, mode === 'responses');
  assert.equal(selected.size, session.tools?.length, 'The configured session must have unique tool names');
  if (hosted) {
    // The comparison conversations do not grant subagent delegation.
    const permitted = new Set([...selected].filter(name => !isSubagentTool(name)));
    assert.equal(hosted.length, permitted.size);
    assert.deepEqual(new Set(hosted), permitted);
  }

  const trace = z.object({ delegation_id: z.string(), event: z.object({type: z.literal('response.output_item.done'),
    item: z.object({ type: z.literal('function_call'), name: z.string(), arguments: z.string(), call_id: z.string() })}) });
  const result = z.object({type: z.literal('response.item.create'), item: z.object({
    type: z.literal('function_call_output'), call_id: z.string(), output: z.string()
  })});
  // All stamps use the worker wall clock, including the handoff sent back to the API.
  const stamp = (stage: string, details: {
    delegationId?: string | null; responseId?: string; itemType?: string; mediaMs?: number; eventId?: string;
  } = {}) =>
    appendFileSync(join(directory, 'comparison-provider-timing.jsonl'), JSON.stringify({
      at: Date.now(), conversationId: session.conversationId, epoch: session.epoch, stage, ...details
    }) + '\n');
  const lifecycle = z.object({
    type: z.string(), event_id: z.string().optional(), delegation: z.object({ id: z.string() }).optional(), delegation_id: z.string().nullish(),
    offset_ms: z.number().optional(), end_ms: z.number().optional(),
    event: z.object({ type: z.string(), response: z.object({ id: z.string() }).optional(),
      item: z.object({ type: z.string() }).optional() }).optional()
  });
  const roundEvents = new Set(['response.created', 'response.output_item.added', 'response.output_item.done',
    'response.function_call_arguments.done', 'response.completed', 'response.failed', 'response.cancelled', 'response.incomplete']);
  const observedPeer: typeof peer = events => {
    const connection = peer({ ...events, control(value) {
      const header = lifecycle.safeParse(value).data;
      if (header?.type === 'session.delegation.created') stamp(header.type, { delegationId: header.delegation?.id, mediaMs: header.offset_ms });
      if (header?.type === 'session.input_transcript.delta' || header?.type === 'session.output_transcript.delta')
        stamp(header.type, { eventId: header.event_id, mediaMs: header.end_ms });
      if (header?.type === 'response.event' && header.event && roundEvents.has(header.event.type)) {
        stamp(header.event.type, {
          delegationId: header.delegation_id, responseId: header.event.response?.id, itemType: header.event.item?.type
        });
      }
      const parsed = trace.safeParse(value);
      if (parsed.success) {
        const { delegation_id, event } = parsed.data;
        appendFileSync(join(directory, 'comparison-hosted-calls.jsonl'), JSON.stringify({
          at: Date.now(), conversationId: session.conversationId, epoch: session.epoch, delegationId: delegation_id,
          name: event.item.name, callId: event.item.call_id, args: event.item.arguments
        }) + '\n');
      }
      events.control(value);
    } });
    let firstInput = true;
    let firstSpeech = true;
    const append = connection.appendAudio.bind(connection);
    connection.appendAudio = pcm => {
      append(pcm);
      if (firstInput) {
        firstInput = false;
        stamp('gaia.peer.first_input');
      }
      if (firstSpeech) {
        const buffer = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
        for (let i = 0; i + 1 < buffer.length; i += 2) {
          if (Math.abs(buffer.readInt16LE(i)) > 128) {
            firstSpeech = false;
            stamp('gaia.peer.first_signal');
            break;
          }
        }
      }
    };
    const send = connection.sendControl.bind(connection);
    connection.sendControl = command => {
      send(command);
      const context = z.object({type: z.literal('response.item.create'), item: z.object({
        type: z.literal('message'), role: z.literal('assistant'), content: z.string()
      })}).safeParse(command);
      if (context.success) appendFileSync(join(directory, 'comparison-hosted-results.jsonl'), JSON.stringify({
        at: Date.now(), conversationId: session.conversationId, kind: 'task_update', output: context.data.item.content
      }) + '\n');
      const data = result.safeParse(command);
      if (data.success) appendFileSync(join(directory, 'comparison-hosted-results.jsonl'), JSON.stringify({
        at: Date.now(), conversationId: session.conversationId, callId: data.data.item.call_id, output: data.data.item.output
      }) + '\n');
    };

    return connection;
  };
  const nativeReceipts = new Map<string, string>();
  const live = OpenAILiveRtcConnection.connect(client, input, observedPeer, event => {
    if (event.type === 'ack' && event.commandType === 'session.instructions.appended') {
      const receipt = nativeReceipts.get(event.commandId);
      if (receipt) {
        nativeReceipts.delete(event.commandId);
        appendFileSync(join(directory, 'comparison-native-receipts.jsonl'), JSON.stringify({
          at: Date.now(), conversationId: session.conversationId, commandId: event.commandId,
          instruction: receipt, acknowledgment: event.commandType
        }) + '\n');
      }
    }
    if (event.type === 'delegation') stamp('gaia.worker.handoff', { delegationId: event.id });
    if (event.type === 'transcript')
      stamp('gaia.worker.transcript', { eventId: event.id, mediaMs: event.endMs, itemType: event.speaker });
    if (event.type === 'ack' && event.commandId.startsWith('handoff-state:')) stamp('gaia.initial_task_state');
    if (event.type === 'transcript' && event.speaker === 'assistant' && event.id.startsWith('result:')) {
      appendFileSync(join(directory, 'comparison-receipt-audio.jsonl'), JSON.stringify({
        at: Date.now(), conversationId: session.conversationId, commandId: event.id, text: event.text,
        startMs: event.startMs, endMs: event.endMs
      }) + '\n');
    }
    if (event.type === 'error' || event.type === 'closed') appendFileSync(join(directory, 'comparison-provider-events.jsonl'),
      JSON.stringify({conversationId: session.conversationId, epoch: session.epoch, at: Date.now(), type: event.type,
        code: event.type === 'error' ? event.code : undefined,
        diagnostic: event.type === 'error' ? event.diagnostic : undefined}) + '\n');
    receive(event);
  }, {
    ...(process.env.GAIA_PAIRED_ACTIVE_RECEIPT === 'true' && { receiptReadback: 'active_call' as const }),
    synthesizeReceipt: async (api, voice, text, signal) => {
      const started = Date.now();
      const attempt = randomUUID();
      const trace = (stage: string) => appendFileSync(join(directory, 'comparison-receipt-transport.jsonl'), JSON.stringify({
        at: Date.now(), conversationId: session.conversationId, epoch: session.epoch, attempt, stage, voice
      }) + '\n');
      trace('start');
      try {
        const pcm = await synthesizeOpenAIReceipt(api, voice, text, signal);
        const at = Date.now();
        const file = attempt + '.pcm';
        await writeFile(join(directory, file), pcm);
        appendFileSync(join(directory, 'comparison-speech-clips.jsonl'), JSON.stringify({
          conversationId: session.conversationId, attempt, started, at, input: text, voice, file
        }) + '\n');
        trace('completed');

        return pcm;
      } catch (error) {
        trace('transport-error');
        throw error;
      }
    }
  });
  const append = live.appendContext.bind(live);
  live.appendContext = (kind, content, delegationId, commandId) => {
    if (kind === 'receipt') {
      if (process.env.GAIA_PAIRED_ACTIVE_RECEIPT === 'true') {
        const { confirmation } = z.object({ confirmation: z.string() }).parse(JSON.parse(content));
        nativeReceipts.set(commandId, confirmation);
      }
      appendFileSync(join(directory, 'comparison-receipt-transport.jsonl'), JSON.stringify({
        at: Date.now(), conversationId: session.conversationId, epoch: session.epoch, commandId, stage: 'receipt-arrived'
      }) + '\n');
    }
    append(kind, content, delegationId, commandId);
    if (process.env.OPENWEATHER_TOOL_ENABLED === 'true' && kind === 'commentary' && commandId.startsWith('result:')) {
      appendFileSync(join(directory, 'comparison-weather-delivery.jsonl'), JSON.stringify({
        at: Date.now(), conversationId: session.conversationId, commandId
      }) + '\n');
    }
  };

  return live;
});
