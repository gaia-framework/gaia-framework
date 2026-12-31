// Ten native duplex peers; synthetic provider, no credentials or network service changes.
// Measures native conversion/enqueue and recording costs, not OpenAI latency or the API relay target.
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import wrtc from '@roamhq/wrtc';
import { NativeVoicePeer, disposeVoiceMediaRuntime } from '../dist/index.js';
import type { VoiceRecordingWriter as RecordingWriter } from '../../backend-core/src/core/infrastructure/services/voice/recordings/VoiceRecordingWriter.js';
import type { VoiceRecordingSegment } from '../../backend-core/src/core/domain/models/voice/VoiceSession.js';
import type { ContentMediaService } from '../../backend-core/src/core/domain/ports/services/media/ContentMediaService.js';
import type { VoiceSessionRepository } from '../../backend-core/src/core/domain/ports/repositories/voice/VoiceSessionRepository.js';
// Keep runtime execution on built backend artifacts; source imports above are type-only.
type WriterModule = typeof import('../../backend-core/src/core/infrastructure/services/voice/recordings/VoiceRecordingWriter.js');

const writerArtifact = new URL('../../backend-core/build/src/core/infrastructure/services/voice/recordings/VoiceRecordingWriter.js', import.meta.url);
const writerModule: WriterModule = await import(writerArtifact.href);

type SpoolModule = typeof import('../../backend-core/src/core/infrastructure/services/voice/recordings/VoiceSpoolBudget.js');

const spoolArtifact = new URL('../../backend-core/build/src/core/infrastructure/services/voice/recordings/VoiceSpoolBudget.js', import.meta.url);
const spoolModule: SpoolModule = await import(spoolArtifact.href);
const { VoiceRecordingWriter } = writerModule;
const { VoiceSpoolBudget } = spoolModule;

assert.equal(typeof VoiceRecordingWriter, 'function');

assert.equal(typeof VoiceSpoolBudget, 'function');

interface LoadCall {
    frames: number;
    returnedSamples: number;
    energy: number;
    dropped: number;
    inputFrames: number;
    position: number;
    running: boolean;
    started?: number;
    writer?: RecordingWriter;
    peer?: NativeVoicePeer;
    remote?: InstanceType<typeof wrtc.RTCPeerConnection>;
    source?: InstanceType<typeof wrtc.nonstandard.RTCAudioSource>;
    track?: ReturnType<InstanceType<typeof wrtc.nonstandard.RTCAudioSource>['createTrack']>;
    sink?: InstanceType<typeof wrtc.nonstandard.RTCAudioSink>;
    channel?: RTCDataChannel;
}

interface PhaseMeasurements {
    recording: boolean;
    durationMs: number;
    inputEnqueueP95Ms: number;
    outputRecordingP95Ms: number;
    eventLoopP95Ms: number;
    eventLoopMaxMs: number;
    memory: Array<NodeJS.MemoryUsage & {
        ms: number;
    }>;
    calls: Array<{
        inputFrames: number;
        returnedFrames: number;
        returnedSamples: number;
        nonSilent: boolean;
        droppedSamples: number;
    }>;
    storedWavs?: number;
    remainingSpoolBytes?: number;
    cpuMs?: number;
    wallMs?: number;
}

interface LoadResult {
    node: string;
    platform: string;
    arch: string;
    sessions: number;
    scope: string;
    phases: PhaseMeasurements[];
    recordingAdditionalEnqueueP95Ms?: number;
    status?: 'passed' | 'failed';
    error?: string;
}
/** Fixture ports fail closed if recording starts depending on an unimplemented operation. */
function fixturePort<T extends object>(implemented: Partial<T>): T {
    return new Proxy(implemented, {
        get(target, property) {
            const value: unknown = Reflect.get(target, property);
            assert(value !== undefined, `Unexpected fixture port operation: ${String(property)}`);
            return value;
        },
    }) as T;
}

assert.equal(Number(process.versions.node.split('.')[0]), 24);

assert.equal(typeof global.gc, 'function', 'Use --expose-gc, matching worker teardown');

const directory = await mkdtemp(join(tmpdir(), 'gaia-native-load-'));

console.log('NATIVE_LOAD ' + directory);

const result: LoadResult = {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    sessions: 10,
    scope: 'Native duplex RTP, Opus decode, stateful 24/48 kHz conversion, paced microphone and GAIA disk/WAV writer; excludes API/worker channel and provider network',
    phases: [],
};
const deadline = setTimeout(() => {
    console.error('Native load deadline');
    process.exit(1);
}, 150000);

try {
    for (const recording of [false, true])
        result.phases.push(await phase(recording));
    result.recordingAdditionalEnqueueP95Ms = result.phases[1].inputEnqueueP95Ms - result.phases[0].inputEnqueueP95Ms;
    result.status = 'passed';
}
catch (error) {
    result.status = 'failed';
    result.error = String(error);
    process.exitCode = 1;
}
finally {
    await disposeVoiceMediaRuntime();
    clearTimeout(deadline);
    await writeFile(join(directory, 'acceptance.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
}

async function phase(recording: boolean): Promise<PhaseMeasurements> {
    const calls: LoadCall[] = [];
    const inputCosts: number[] = [];
    const outputCosts: number[] = [];
    const memory: PhaseMeasurements["memory"] = [];
    const lag = monitorEventLoopDelay({ resolution: 10 });
    lag.enable();
    const spool = new VoiceSpoolBudget(join(directory, 'spool'), 64 * 1024 * 1024);
    const started = performance.now();
    const cpu = process.cpuUsage();
    let failure: unknown;
    let timer: NodeJS.Timeout | undefined;
    const metadata = new Map<string, VoiceRecordingSegment>();
    let stored = 0;
    const sessions = fixturePort<VoiceSessionRepository>({ async saveRecording(_session, segment) {
            metadata.set(segment.id, structuredClone(segment));
        },
        async recordings() {
            return [...metadata.values()];
        }, wasDeleted() {
            return Promise.resolve(false);
        } });
    const media = fixturePort<ContentMediaService>({ async storeBinaryMedia(input) {
            const bytes = Buffer.from(input.data);
            assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
            const mediaId = `wav-${recording}-${stored++}`;
            await writeFile(join(directory, mediaId + '.wav'), bytes);
            return { type: 'audio', mediaId };
        } });
    try {
        for (let index = 0; index < 10; index++) {
            const call: LoadCall = { frames: 0, returnedSamples: 0, energy: 0, dropped: 0, inputFrames: 0, position: 0, running: false };
            calls.push(call);
            call.writer = new VoiceRecordingWriter({ sessionId: `load-${recording}-${index}`, userId: 'fixture',
                conversationId: 'fixture', epoch: 1, generation: 1, modelId: 'synthetic', voice: 'synthetic', status: 'active',
                contextRevision: 0, startedAt: 0, updatedAt: 0, ownerId: 'fixture', leaseExpiresAt: Date.now() + 120000,
                recordingStatus: 'off', usageComplete: false }, { assistantEnabled: false, fullCallAllowed: true,
                segmentMs: 5000, maxPendingBytes: 1048576, spoolDirectory: spool.root, spoolBudget: spool,
                failed: error => {
                    failure ??= error;
                } }, media, sessions, () => {
            });
            call.peer = new NativeVoicePeer({ control() {
                }, state(state) {
                    if (state === 'failed')
                        failure ??= new Error('Native ICE failed');
                },
                dropped(samples) {
                    if (call.running)
                        call.dropped += samples;
                }, audio(pcm) {
                    if (!call.running)
                        return;
                    call.frames++;
                    call.returnedSamples += pcm.byteLength / 2;
                    const now = performance.now();
                    const samples = new Int16Array(pcm.buffer, pcm.byteOffset, pcm.byteLength / 2);
                    for (const value of samples)
                        call.energy += Math.abs(value);
                    call.writer!.append('output', pcm, now - call.started! - pcm.byteLength / 48);
                    outputCosts.push(performance.now() - now);
                } });
            call.remote = new wrtc.RTCPeerConnection();
            call.source = new wrtc.nonstandard.RTCAudioSource();
            call.track = call.source.createTrack();
            call.remote.addTrack(call.track);
            call.remote.ondatachannel = event => {
                call.channel = event.channel;
            };
            call.remote.ontrack = event => {
                call.sink = new wrtc.nonstandard.RTCAudioSink(event.track);
                call.sink.ondata = (frame: {
                    samples: Int16Array;
                    sampleRate: number;
                    channelCount: number;
                }) => call.source!.onData({ samples: frame.samples, sampleRate: frame.sampleRate,
                    bitsPerSample: 16, channelCount: frame.channelCount, numberOfFrames: frame.samples.length / frame.channelCount });
            };
            const offer = await call.peer.createOffer(AbortSignal.timeout(10000));
            await call.remote.setRemoteDescription({ type: 'offer', sdp: offer });
            await call.remote.setLocalDescription(await call.remote.createAnswer());
            await gathered(call.remote);
            assert(call.remote.localDescription, 'Synthetic answer missing');
            await call.peer.acceptAnswer(call.remote.localDescription.sdp);
            call.peer.setMicrophoneMuted(false);
        }
        await delay(1500);
        const steady = performance.now();
        let nextMemory = steady;
        for (const call of calls) {
            call.started = steady;
            call.running = true;
            if (recording)
                call.writer!.setFullCallEnabled(true, 0);
        }
        lag.reset();
        timer = setInterval(() => {
            for (const call of calls) {
                const pcm = new Int16Array(480);
                for (let n = 0; n < pcm.length; n++)
                    pcm[n] = Math.round(6000 * Math.sin(2 * Math.PI * 440 * call.position++ / 24000));
                const bytes = new Uint8Array(pcm.buffer);
                const now = performance.now();
                call.writer!.append('input', bytes, now - steady);
                call.peer!.appendAudio(bytes);
                inputCosts.push(performance.now() - now);
                call.inputFrames++;
            }
            if (performance.now() >= nextMemory) {
                memory.push({ ms: performance.now() - steady, ...process.memoryUsage() });
                nextMemory += 1000;
            }
        }, 20);
        await delay(20000);
        clearInterval(timer);
        timer = undefined;
        const durationMs = performance.now() - steady;
        for (const call of calls)
            call.running = false;
        assert(!failure, String(failure));
        const measurements: PhaseMeasurements = { recording, durationMs, inputEnqueueP95Ms: p95(inputCosts), outputRecordingP95Ms: p95(outputCosts),
            eventLoopP95Ms: lag.percentile(95) / 1e6, eventLoopMaxMs: lag.max / 1e6, memory,
            calls: calls.map(call => ({ inputFrames: call.inputFrames, returnedFrames: call.frames, returnedSamples: call.returnedSamples,
                nonSilent: call.energy > 1000, droppedSamples: call.dropped })) };
        await writeFile(join(directory, `phase-${recording}.json`), JSON.stringify(measurements, null, 2));
        for (const call of calls)
            assert(call.returnedSamples >= durationMs * 24 * .9 && call.energy > 1000, 'Every native duplex peer decodes at least 90 percent of the expected sample duration');
        await Promise.all(calls.map(call => call.writer!.close(durationMs)));
        assert(!failure, String(failure));
        if (recording)
            assert(stored >= 40 && [...metadata.values()].every(item => item.status === 'available'), 'All rotated recording segments finalize');
        measurements.storedWavs = stored;
        measurements.remainingSpoolBytes = await directoryBytes(spool.root);
        const usage = process.cpuUsage(cpu);
        measurements.cpuMs = (usage.user + usage.system) / 1000;
        measurements.wallMs = performance.now() - started;
        return measurements;
    }
    finally {
        clearInterval(timer);
        lag.disable();
        for (const call of calls) {
            call.running = false;
            if (call.sink) {
                call.sink.ondata = null;
                call.sink.stop();
            }
            if (call.remote) {
                call.remote.ontrack = null;
                call.remote.ondatachannel = null;
                for (const receiver of call.remote.getReceivers())
                    receiver.track?.stop();
            }
            call.track?.stop();
            call.channel?.close();
            call.remote?.close();
            call.peer?.close();
            await call.writer?.close(performance.now() - (call.started ?? started)).catch(() => {
            });
            call.peer = undefined;
            call.remote = undefined;
            call.source = undefined;
            call.track = undefined;
            call.sink = undefined;
            call.channel = undefined;
        }
        for (let pass = 0; pass < 10; pass++) {
            await delay(100);
            global.gc!();
        }
    }
}

function p95(values: number[]): number {
    return values.sort((a, b) => a - b)[Math.floor(values.length * .95)] ?? 0;
}

async function gathered(peer: InstanceType<typeof wrtc.RTCPeerConnection>): Promise<void> {
    const deadline = performance.now() + 8000;
    while (peer.iceGatheringState !== 'complete') {
        assert(performance.now() < deadline, 'Synthetic answer ICE timeout');
        await delay(20);
    }
}

async function directoryBytes(root: string): Promise<number> {
    let bytes = 0;
    for (const item of await readdir(root, { withFileTypes: true }).catch(() => [])) {
        const file = join(root, item.name);
        bytes += item.isDirectory() ? await directoryBytes(file) : (await stat(file)).size;
    }
    return bytes;
}
