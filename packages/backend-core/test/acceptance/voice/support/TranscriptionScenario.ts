import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import type { LiveTranscriptionConfiguration, LiveTranscriptionEvent } from '../../../../../core-sdk/src/models/Transcription.js';

export interface TranscriptionScenarioOptions {
    cancel?: boolean;
    silence?: boolean;
    timeoutMs?: number;
    expectedText?: RegExp;
}

export interface TranscriptionScenarioResult {
    status: 'passed' | 'failed' | 'unverified';
    category?: string;
    complete?: boolean;
    finalCount?: number;
    latencyMs: number;
}

function decodeEvent(raw: WebSocket.RawData): LiveTranscriptionEvent {
    const value: unknown = JSON.parse(raw.toString());
    assert(value && typeof value === 'object' && 'type' in value && 'sequence' in value);
    assert(typeof value.type === 'string' && typeof value.sequence === 'number'
        && Number.isSafeInteger(value.sequence) && value.sequence > 0);
    switch (value.type) {
        case 'transcription.configured':
            assert('model' in value && typeof value.model === 'string');
            break;
        case 'transcription.final':
        case 'transcription.partial':
            assert('text' in value && typeof value.text === 'string');
            break;
        case 'transcription.stopped':
            assert('complete' in value && typeof value.complete === 'boolean');
            break;
        case 'transcription.failure':
            assert('code' in value && typeof value.code === 'string');
            break;
        case 'transcription.committed':
            break;
        default:
            throw new Error('Unknown transcription event');
    }
    return value as LiveTranscriptionEvent;
}
/** One bounded, paced socket scenario; no retries, microphone or audible playback. */
export function liveCase(base: string, cookie: string, pcm: Buffer, config: LiveTranscriptionConfiguration, options: TranscriptionScenarioOptions = {}): Promise<TranscriptionScenarioResult> {
    const started = Date.now();
    const url = new URL('/realtime/transcriptions', base);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return new Promise(resolve => {
        const socket = new WebSocket(url, { headers: { cookie, origin: new URL(base).origin } });
        const events: LiveTranscriptionEvent[] = [];
        let finished = false;
        let configured = false;
        let terminalRequested = false;
        const finish = (result: Omit<TranscriptionScenarioResult, 'latencyMs'>) => {
            if (finished)
                return;
            finished = true;
            clearTimeout(timer);
            socket.terminate();
            resolve({ ...result, latencyMs: Date.now() - started });
        };
        const timer = setTimeout(() => finish({ status: 'failed', category: 'deadline' }), options.timeoutMs ?? 90000);
        socket.on('open', () => socket.send(JSON.stringify({ type: 'transcription.configure', config })));
        socket.on('error', () => finish({ status: 'failed', category: 'websocket_error' }));
        socket.on('close', () => finish({ status: 'failed', category: 'premature_close' }));
        const sendAudio = async () => {
            const audioStarted = performance.now();
            for (let offset = 0; offset < pcm.length; offset += 4800) {
                if (finished)
                    return;
                socket.send(pcm.subarray(offset, offset + 4800));
                await delay(Math.max(0, audioStarted + Math.min(offset + 4800, pcm.length) / 48 - performance.now()));
            }
            if (!finished) {
                terminalRequested = true;
                socket.send(JSON.stringify({ type: options.cancel ? 'transcription.cancel' : 'transcription.stop' }));
            }
        };
        const receive = async (raw: WebSocket.RawData) => {
            const event = decodeEvent(raw);
            events.push(event);
            if (event.type === 'transcription.failure') {
                const unavailable = /authentication|rate_limit|quota|model_not_found|permission|provider_unavailable|transport_error/.test(event.code);
                finish({ status: unavailable ? 'unverified' : 'failed', category: event.code });
                return;
            }
            if (event.type === 'transcription.configured') {
                assert(!configured, 'Repeated configuration must not resend input');
                assert.equal(event.model, config.model);
                configured = true;
                await sendAudio();
            }
            if (event.type === 'transcription.stopped') {
                assert(configured && terminalRequested, 'Terminal event requires an admitted, completed input send');
                const finals = events.filter((item): item is Extract<LiveTranscriptionEvent, {
                    type: 'transcription.final';
                }> => item.type === 'transcription.final');
                const text = finals.map(item => item.text).join(' ');
                const ordered = events.every((item, index) => index === 0 || item.sequence > events[index - 1].sequence);
                const textMatches = options.silence ? !text.trim() : (options.expectedText ?? /blue.*robot/i).test(text);
                const annotated = (!config.diarization || finals.some(item => item.speaker))
                    && (!config.timestamps || finals.every(item => typeof item.startSeconds === 'number'
                        && Number.isFinite(item.startSeconds) && item.startSeconds >= 0
                        && typeof item.endSeconds === 'number' && Number.isFinite(item.endSeconds)
                        && item.endSeconds >= item.startSeconds));
                const valid = options.cancel ? !event.complete : event.complete && textMatches && annotated;
                finish({ status: valid && ordered ? 'passed' : 'failed', complete: event.complete, finalCount: finals.length });
            }
        };
        socket.on('message', raw => {
            void receive(raw).catch(error => finish({ status: 'failed', category: error instanceof Error ? error.name : 'invalid_event' }));
        });
    });
}

export function rejectedWebSocket(base: string, headers: Readonly<Record<string, string>>, expected: number, route = '/realtime/transcriptions'): Promise<void> {
    const url = new URL(route, base);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return new Promise((resolve, reject) => {
        const socket = new WebSocket(url, { headers: { origin: new URL(base).origin, ...headers } });
        let finished = false;
        const finish = (error?: Error) => {
            if (finished)
                return;
            finished = true;
            clearTimeout(timer);
            socket.terminate();
            if (error)
                reject(error);
            else
                resolve();
        };
        const timer = setTimeout(() => finish(new Error('auth rejection timeout')), 5000);
        socket.on('unexpected-response', (_request, response) => {
            response.resume();
            finish(expected === response.statusCode ? undefined : new Error('unexpected rejection status'));
        });
        socket.on('error', () => {
        });
        socket.on('close', code => finish(expected === code ? undefined : new Error('unexpected auth close')));
    });
}
