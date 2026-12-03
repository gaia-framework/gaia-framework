import assert from 'node:assert/strict';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { parseEnv, promisify } from 'node:util';
import WebSocket from 'ws';
import type { VoiceUpgradeCloudClient, UpgradeMediaGrant } from './VoiceUpgradeCloudClient.js';
import { parseUpgradeRecordings, persistentVolumeClaimIds, requireJsonObject, requireString, verifyUpgradeRecordings } from './VoiceUpgradeEvidence.js';
import { encodeVoiceAudioFrame } from '../../../../src/shared/utils/voice/VoiceAudioFrame.js';

const exec = promisify(execFile);
const option = (name: string) => {
    const index = process.argv.indexOf(name);
    assert(index >= 0 && process.argv[index + 1], `Missing ${name}`);
    return process.argv[index + 1];
};
const cloud = process.argv.includes('--livekit-cloud');
const CloudClient = cloud ? (await import('./VoiceUpgradeCloudClient.js')).VoiceUpgradeCloudClient : undefined;
const namespace = option('--namespace');

assert(/^vc\d+-voice-acceptance$/.test(namespace), 'Only an existing isolated voice acceptance namespace is allowed');

const image = option('--image');

assert(/^localhost:5000\/gaia-voice-matrix-backend@sha256:[a-f0-9]{64}$/.test(image), 'Use the recorded local candidate digest');

const mediaImage = process.argv.includes('--media-image') ? option('--media-image') : undefined;

if (mediaImage)
    assert(/^localhost:5000\/gaia-voice-matrix-media@sha256:[a-f0-9]{64}$/.test(mediaImage), 'Use the recorded local media digest');

const directory = resolve(option('--evidence'));
const credentials = parseEnv(await readFile(option('--credential-file'), 'utf8'));
const pcmFile = await readFile(option('--microphone-wav'));
const dataAt = pcmFile.indexOf(Buffer.from('data'), 12);

assert(dataAt > 0, 'Expected a generated WAV fixture');

const pcm = pcmFile.subarray(dataAt + 8, dataAt + 8 + pcmFile.readUInt32LE(dataAt + 4));

await mkdir(directory, { recursive: false });

const report: Record<string, unknown> = { namespace, image, mediaImage, context: 'docker-desktop', status: 'failed',
    physicalAudio: false, transport: cloud ? 'livekit-cloud' : 'websocket', microphoneSha256: createHash('sha256').update(pcmFile).digest('hex') };
const resources = ['deployment/gaia-distributed-gaia-backend', 'deployment/gaia-distributed-gaia-backend-worker', 'statefulset/gaia-distributed-voice-media'];
const backups = new Map<string, {
    original: Record<string, string>;
    added: string[];
}>();
let forward: ChildProcess | undefined;
let socket: WebSocket | undefined;
let room: VoiceUpgradeCloudClient | undefined;
let audio: NodeJS.Timeout | undefined;
let base: string;
let headers: Record<string, string>;
let sequence = 0;
let outputBytes = 0;
let beforeRecoveryAudio = 0;
let ready: {
    sessionId: string;
    epoch: number;
    generation: number;
} | undefined;
const events: Array<Record<string, unknown>> = [];

async function kube(args: string[], timeout = 120000): Promise<string> {
    const result = await exec('kubectl', ['--context', 'docker-desktop', '-n', namespace, ...args], { windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 });
    return result.stdout;
}

async function wait(predicate: () => Promise<boolean> | boolean, label: string, milliseconds = 120000) {
    const until = Date.now() + milliseconds;
    while (!await predicate()) {
        assert(Date.now() < until, `${label} deadline`);
        await new Promise(resolveWait => setTimeout(resolveWait, 250));
    }
}

async function patchSecret(name: string, values: Record<string, string>) {
    const secret = JSON.parse(await kube(['get', 'secret', name, '-o', 'json']));
    backups.set(name, { original: secret.data, added: Object.keys(values).filter(key => !(key in secret.data)) });
    await writeFile(join(directory, `${name}.before.private.json`), JSON.stringify(secret));
    const data = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, Buffer.from(value).toString('base64')]));
    const path = join(directory, `${name}.patch.private.json`);
    await writeFile(path, JSON.stringify({ data }));
    await kube(['patch', 'secret', name, '--type=merge', '--patch-file', path]);
}

async function rollout(resource: string) {
    await kube(['rollout', 'status', resource, '--timeout=600s'], 610000);
}

async function startForward() {
    forward?.kill();
    const server = createServer();
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const address = server.address();
    assert(address && typeof address !== 'string');
    const port = address.port;
    await new Promise<void>(done => server.close(() => done()));
    base = `http://127.0.0.1:${port}`;
    forward = spawn('kubectl', ['--context', 'docker-desktop', '-n', namespace, 'port-forward',
        'service/gaia-distributed-gaia-backend', `${port}:3001`], { windowsHide: true, stdio: 'ignore' });
    await wait(async () => fetch(base + '/health/ready', { signal: AbortSignal.timeout(1500) }).then((r: Response) => r.ok).catch(() => false), 'API port-forward');
}

async function api(path: string, body?: unknown): Promise<Record<string, unknown>> {
    const response = await fetch(base + '/api/v1' + path, { headers, method: body === undefined ? 'GET' : 'POST',
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    assert(response.ok, `${path}: HTTP ${response.status}`);
    return requireJsonObject(await response.json(), path);
}

function send(type: string, payload: unknown = {}) {
    assert(socket?.readyState === WebSocket.OPEN && ready);
    socket.send(JSON.stringify({ version: 1, id: `upgrade-${Date.now()}`, type, payload, ...ready }));
}

async function connect(conversationId: string, recoverSessionId?: string) {
    ready = undefined;
    socket = new WebSocket(base.replace('http:', 'ws:') + '/live', { headers: { cookie: headers.cookie, origin: 'http://localhost' } });
    let failure: string | undefined;
    socket.on('error', error => {
        failure = error.message;
    });
    socket.on('message', bytes => {
        const event = JSON.parse(bytes.toString());
        if (event.type === 'voice.audio.delta')
            outputBytes += Buffer.from(event.payload.audio, 'base64').length;
        else
            events.push(event);
        if (cloud && event.type === 'voice.session.media') {
            const grant = event.payload.grant as UpgradeMediaGrant;
            assert(CloudClient);
            room = new CloudClient(grant, bytes => {
                outputBytes += bytes;
            }, state => events.push({ type: 'acceptance.cloud.state', state, at: new Date().toISOString() }));
            void room.connect().then(() => socket!.send(JSON.stringify({ version: 1, id: 'media-ready',
                type: 'voice.media.ready', sessionId: event.sessionId, epoch: event.epoch, generation: event.generation,
                payload: { mediaGeneration: grant.mediaGeneration } }))).catch(error => {
                failure = String(error);
            });
        }
        if (event.type === 'voice.session.ready')
            ready = { sessionId: event.sessionId, epoch: event.epoch, generation: event.generation };
        if (event.type === 'voice.error' && event.payload.fatal)
            failure = event.payload.code;
    });
    await wait(() => {
        assert(!failure, failure);
        return socket!.readyState === WebSocket.OPEN;
    }, 'Voice connection');
    socket.send(JSON.stringify({ version: 1, id: 'configure', type: 'voice.session.configure', payload: {
            conversationId, modelId: 'openai:gpt-live-1.1', voice: 'marin', clientCapabilities: { transports: [cloud ? 'webrtc' : 'websocket'] }, ...(recoverSessionId ? { recoverSessionId } : {})
        } }));
    await wait(() => {
        assert(!failure, failure);
        return !!ready;
    }, 'Live Ready');
    assert(!cloud || room, 'Cloud Ready requires an admitted RTC media grant');
    sequence = 0;
    const began = performance.now();
    audio = setInterval(() => {
        if (socket?.readyState !== WebSocket.OPEN || !ready)
            return;
        // Current-epoch synthetic microphone only; never resend pre-upgrade buffers.
        const frameBytes = cloud ? 960 : 1920;
        const samples = Buffer.alloc(frameBytes);
        if (!recoverSessionId && sequence * frameBytes < pcm.length)
            pcm.copy(samples, 0, sequence * frameBytes, Math.min((sequence + 1) * frameBytes, pcm.length));
        if (cloud)
            room!.append(samples);
        else
            socket.send(encodeVoiceAudioFrame({ sequence, sampleOffset: sequence * 960,
                capturedAtMs: performance.now() - began, pcm: samples }));
        sequence++;
    }, cloud ? 20 : 40);
}

try {
    const activeLeases = await kube(['exec', 'deployment/gaia-postgres', '--', 'psql', '-U', 'gaia', '-d', 'gaia', '-tAc',
        'SELECT count(*) FROM voice_sessions WHERE "leaseExpiresAt" > extract(epoch from clock_timestamp()) * 1000']);
    assert.equal(activeLeases.trim(), '0', 'Acceptance namespace has active voice leases; do not interrupt an existing call');
    const before = JSON.parse(await kube(['get', 'deployments,statefulsets,pvc', '-o', 'json']));
    await writeFile(join(directory, 'resources-before.json'), JSON.stringify(before));
    const previousApi = before.items.find((item: {
        metadata: {
            name: string;
        };
    }) => item.metadata.name === 'gaia-distributed-gaia-backend');
    const previousMedia = before.items.find((item: {
        metadata: {
            name: string;
        };
    }) => item.metadata.name === 'gaia-distributed-voice-media');
    assert(previousApi && (previousApi.spec.template.spec.containers[0].image !== image
        || (mediaImage && previousMedia?.spec.template.spec.containers[0].image !== mediaImage)), 'An image-upgrade test requires a different candidate image; a forced reconnect is not an upgrade');
    const secret = JSON.parse(await kube(['get', 'secret', 'gaia-backend-env', '-o', 'json']));
    for (const key of ['OPENAI_API_KEY', 'AZURE_FOUNDRY_PROJECT_ENDPOINT', 'AZURE_FOUNDRY_PROJECT_API_KEY'])
        assert(credentials[key], `Missing ${key}`);
    const live: Record<string, string> = { OPENAI_API_KEY: credentials.OPENAI_API_KEY!, GAIA_CONFIG_ai_speech_live_enabled: 'true',
        GAIA_CONFIG_ai_speech_live_clientTransport: cloud ? 'webrtc' : 'websocket', GAIA_CONFIG_ai_speech_live_fullCallRecordingEnabled: 'true' };
    if (cloud) {
        for (const key of ['LIVE_KIT_WEBSOCKET_URL', 'LIVE_KIT_API_KEY', 'LIVE_KIT_API_SECRET'])
            assert(credentials[key], `Missing ${key}`);
        const url = new URL(credentials.LIVE_KIT_WEBSOCKET_URL!);
        assert(url.protocol === 'wss:' && url.hostname.endsWith('.livekit.cloud'));
        live.GAIA_CONFIG_voiceMedia_livekit_connectionSource = 'explicit';
        live.GAIA_CONFIG_voiceMedia_livekit_connection = JSON.stringify({ deployment: 'cloud', websocketUrl: url.href,
            apiUrl: url.href.replace('wss:', 'https:'), apiKey: credentials.LIVE_KIT_API_KEY, apiSecret: credentials.LIVE_KIT_API_SECRET });
    }
    await patchSecret('gaia-backend-env', { ...live, AZURE_FOUNDRY_PROJECT_ENDPOINT: credentials.AZURE_FOUNDRY_PROJECT_ENDPOINT!,
        AZURE_FOUNDRY_PROJECT_API_KEY: credentials.AZURE_FOUNDRY_PROJECT_API_KEY!, AZURE_LLM_PROVIDER_ENABLED: 'true',
        GAIA_CONFIG_ai_llm_providers_azure_enabled: 'true', GAIA_CONFIG_ai_llm_providers_azure_deployments: JSON.stringify({ 'gpt-6-astra': { api: 'responses' } }),
        GAIA_CONFIG_voiceMedia_backendModels: JSON.stringify({ intent: 'azure/gpt-6-astra', run: 'azure/gpt-6-astra' }) });
    await patchSecret('gaia-voice-runtime', live);
    for (const resource of resources)
        await kube(['rollout', 'restart', resource]);
    for (const resource of resources)
        await rollout(resource);
    await startForward();
    const login = await fetch(base! + '/api/v1/auth/login', { method: 'POST', headers: {
            'content-type': 'application/json', origin: 'http://localhost', 'sec-fetch-site': 'same-origin'
        }, body: JSON.stringify({ email: Buffer.from(secret.data.INITIAL_OWNER_EMAIL, 'base64').toString(),
            password: Buffer.from(secret.data.INITIAL_OWNER_PASSWORD, 'base64').toString() }) });
    assert(login.ok, 'Acceptance owner login failed');
    const account = requireJsonObject(await login.json(), 'login response');
    const csrfToken = requireString(account.csrfToken, 'login csrfToken');
    headers = { 'content-type': 'application/json', origin: 'http://localhost', 'sec-fetch-site': 'same-origin',
        cookie: login.headers.getSetCookie().map((value: string) => value.split(';')[0]).join('; '), 'x-gaia-csrf': csrfToken };
    const conversation = await api('/conversations', { title: 'Isolated real-provider rolling upgrade', model: 'azure/gpt-6-astra', tools: [] });
    const conversationId = requireString(conversation.id, 'conversation id');
    report.conversationId = conversationId;
    await connect(conversationId);
    const original = { ...ready! };
    report.beforeIdentity = original;
    send('voice.recording.set', { enabled: true });
    await wait(() => outputBytes > 48000, 'Real-provider audio before upgrade');
    report.outputBytesBefore = outputBytes;
    console.log('LIVE_UPGRADE_ACTIVE ' + original.sessionId);
    // Upgrade the selected workloads while the provider call and recording are active.
    await kube(['set', 'image', resources[0], 'api=' + image]);
    await kube(['set', 'image', resources[1], 'worker=' + image]);
    if (mediaImage)
        await kube(['set', 'image', resources[2], 'voice-worker=' + mediaImage]);
    await Promise.all(resources.slice(0, mediaImage ? 3 : 2).map(rollout));
    clearInterval(audio);
    await room?.close();
    room = undefined;
    socket?.terminate();
    await startForward();
    await connect(conversationId, original.sessionId);
    assert.equal(ready!.sessionId, original.sessionId);
    assert(ready!.epoch > original.epoch && ready!.generation > original.generation);
    beforeRecoveryAudio = outputBytes;
    send('voice.input.text', { text: 'Please say that you are ready after the reconnect. No task or tool is requested.' });
    await wait(() => outputBytes > beforeRecoveryAudio + (cloud ? 2400 : 24000), 'Real-provider audio after upgrade');
    report.outputBytesAfter = outputBytes - beforeRecoveryAudio;
    report.afterIdentity = ready;
    send('voice.session.close');
    await wait(async () => requireJsonObject((await api('/voice/sessions/' + original.sessionId)).session, 'voice session').status === 'closed', 'Durable close');
    const recordings = parseUpgradeRecordings(await api('/voice/sessions/' + original.sessionId + '/recordings'));
    await writeFile(join(directory, 'recordings.json'), JSON.stringify(recordings));
    report.recordings = verifyUpgradeRecordings(recordings, [original.epoch, ready!.epoch]);
    const after = JSON.parse(await kube(['get', 'deployments,statefulsets,pvc', '-o', 'json']));
    assert.deepEqual(persistentVolumeClaimIds(before), persistentVolumeClaimIds(after), 'Upgrade must preserve recording and database PVC identities');
    await writeFile(join(directory, 'resources-after.json'), JSON.stringify(after));
    report.status = 'passed';
    report.limits = ['Protocol client and synthetic PCM, not a physical microphone or browser.', 'No tool action is executed in this rolling-upgrade case.'];
}
catch (error) {
    report.error = error instanceof Error ? error.message : String(error);
    process.exitCode = 1;
}
finally {
    clearInterval(audio);
    await room?.close().catch(() => {
        report.nativeCleanupFailure = true;
        process.exitCode = 1;
    });
    socket?.terminate();
    forward?.kill();
    if (cloud)
        await (await import('@gaia-framework/voice-media-runtime')).disposeVoiceMediaRuntime().catch(() => {
            report.nativeCleanupFailure = true;
            process.exitCode = 1;
        });
    report.totalOutputBytes = outputBytes;
    report.recoveryOutputBytes = beforeRecoveryAudio ? outputBytes - beforeRecoveryAudio : 0;
    const cleanup: string[] = [];
    for (const [name, backup] of backups) {
        try {
            const path = join(directory, `${name}.restore.private.json`);
            await writeFile(path, JSON.stringify({ data: { ...backup.original, ...Object.fromEntries(backup.added.map(key => [key, null])) } }));
            await kube(['patch', 'secret', name, '--type=merge', '--patch-file', path]);
            cleanup.push(name);
        }
        catch {
            report.cleanupFailure = true;
            process.exitCode = 1;
        }
    }
    if (backups.size) {
        for (const resource of resources) {
            try {
                await kube(['rollout', 'restart', resource]);
                await rollout(resource);
            }
            catch {
                report.cleanupFailure = true;
                process.exitCode = 1;
            }
        }
    }
    report.restoredSecrets = cleanup;
    await writeFile(join(directory, 'events.json'), JSON.stringify(events));
    await writeFile(join(directory, 'result.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
}
