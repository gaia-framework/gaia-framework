import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { LiveVoiceSession } from '../../../../../core-sdk/src/voice/LiveVoiceSession.js';
import type { VoiceSessionEvent, VoiceMediaGrant } from '../../../../../core-sdk/src/voice/VoiceModels.js';
import type { VoiceUpgradeCloudClient } from '../../kubernetes/voice/VoiceUpgradeCloudClient.js';

export interface VoicePeerSettings {
    base: string;
    token: string;
    conversationId: string;
    modelId: string;
    transport: 'websocket' | 'webrtc';
    recoverSessionId?: string;
    voice?: string;
    delegationMode?: 'client' | 'responses';
    deadline?: number;
    syntheticKeepalive?: boolean;
    supportsSubagents?: boolean;
    supportsAgentTeams?: boolean;
    tools?: Array<{ name: string }>;
    origin?: string;
    onEvent?: (event: VoiceSessionEvent) => void;
    onRoomAudio?: (pcm: Uint8Array) => void;
    onNonSilentOutput?: (eventIndex: number, time: number) => void;
}
/** Uses the supported SDK protocol; it never opens a physical microphone or speaker. */
export class VoiceSocketPeer {
    readonly events: VoiceSessionEvent[] = [];
    readonly session: LiveVoiceSession;
    private readonly socket: WebSocket;
    private room?: VoiceUpgradeCloudClient;
    private roomOpening?: Promise<void>;
    private failure?: Error;
    private bytes = 0;
    private lastOutputAt = 0;
    private lastOutputEventIndex = -1;
    private keepalive?: ReturnType<typeof setInterval>;

    constructor(private readonly settings: VoicePeerSettings) {
        const url = new URL('/live', settings.base);
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        this.socket = new WebSocket(url, { headers: { authorization: 'Bearer ' + settings.token, origin: settings.origin ?? new URL(settings.base).origin } });
        const socket = this.socket;
        this.session = new LiveVoiceSession({
            send: data => socket.send(data),
            get bufferedAmount() {
                return socket.bufferedAmount;
            },
            close: () => socket.close()
        }, event => this.receive(event));
        socket.on('error', () => {
            this.failure = new Error('Voice socket transport failed');
        });
        socket.on('message', (raw, binary) => {
            if (binary)
                return;
            try {
                this.session.accept(raw.toString());
            }
            catch {
                this.failure = new Error('Invalid voice protocol event');
            }
        });
        socket.on('close', () => this.session.transportClosed());
    }

    get audioBytes(): number {
        return this.bytes;
    }

    async connect(): Promise<void> {
        await this.wait(() => this.socket.readyState === WebSocket.OPEN, 'socket open');
        this.session.configure({
            conversationId: this.settings.conversationId, modelId: this.settings.modelId,
            voice: this.settings.voice, recoverSessionId: this.settings.recoverSessionId,
            delegationMode: this.settings.delegationMode,
            ...(this.settings.tools && { tools: this.settings.tools }),
            clientCapabilities: {
                transports: [this.settings.transport],
                ...(this.settings.supportsSubagents && { subagents: true }),
                ...(this.settings.supportsAgentTeams && { agentTeams: true })
            }
        });
        await this.wait(() => this.session.ready, 'voice ready', 45000);
        this.session.muteMicrophone(true);
        this.startSyntheticKeepalive();
    }

    private startSyntheticKeepalive(): void {
        clearInterval(this.keepalive);
        if (this.settings.syntheticKeepalive) {
            this.keepalive = setInterval(() => {
                if (!this.session.ready)
                    return;
                try {
                    const silence = new Uint8Array(960);
                    this.capture(silence);
                }
                catch {
                    this.failure = new Error('Synthetic keepalive failed');
                }
            }, 20);
        }
    }

    async wait(predicate: () => boolean, label: string, timeoutMs = 15000): Promise<void> {
        const deadline = Math.min(Date.now() + timeoutMs, this.settings.deadline ?? Infinity);
        while (!predicate()) {
            if (this.failure)
                throw this.failure;
            assert(!this.events.some(event => event.type === 'voice.session.closed'), label + ': session ended');
            assert(Date.now() < deadline, label + ' deadline');
            assert(this.socket.readyState !== WebSocket.CLOSED, label + ': disconnected');
            await delay(20);
        }
        if (this.failure)
            throw this.failure;
    }

    private capture(pcm: Uint8Array): void {
        if (this.room)
            this.room.append(pcm);
        else
            this.session.audio(pcm, performance.now());
    }

    /** Sends a bounded local recording over the selected client media transport. */
    async speak(pcm: Uint8Array, onInputSent?: () => void): Promise<void> {
        assert(this.settings.transport === 'websocket' || this.room, 'WebRTC speech requires a connected room');
        assert(pcm.byteLength > 0 && pcm.byteLength <= 30 * 48000 && pcm.byteLength % 2 === 0,
            'Supply at most thirty seconds of complete PCM16 samples');
        assert(this.session.ready, 'Synthetic speech requires a ready session');
        clearInterval(this.keepalive);
        this.session.muteMicrophone(false);

        try {
            for (let offset = 0; offset < pcm.byteLength; offset += 960) {
                assert(this.session.ready && Date.now() < (this.settings.deadline ?? Infinity), 'Synthetic speech session ended');
                this.capture(pcm.subarray(offset, offset + 960));
                await delay(20);
            }

            onInputSent?.();

            // Send silence through the capture path so provider VAD can close the spoken turn.
            for (let frame = 0; frame < 50 && this.session.ready; frame++) {
                this.capture(new Uint8Array(960));
                await delay(20);
            }
        }
        finally {
            if (this.session.ready)
                this.session.muteMicrophone(true);
            this.startSyntheticKeepalive();
        }
    }

    async disconnect(): Promise<void> {
        // Transport loss deliberately leaves the backend session recoverable.
        clearInterval(this.keepalive);
        this.socket.terminate();
        await this.roomOpening;
        await this.room?.close();
    }

    async end(): Promise<void> {
        assert(this.socket.readyState === WebSocket.OPEN, 'End Call requires an open transport');
        this.session.close();
        await this.wait(() => this.events.some(event => event.type === 'voice.session.closed'), 'End Call');
        await this.disconnect();
    }

    async waitForOutputQuiet(afterEventIndex = 0, timeoutMs = 45000): Promise<void> {
        await this.wait(() => this.lastOutputEventIndex >= afterEventIndex && this.lastOutputAt > 0
            && Date.now() - this.lastOutputAt >= 2000, 'non-silent output followed by a quiet interval', timeoutMs);
    }

    private receivedAudio(pcm: Uint8Array): void {
        this.bytes += pcm.byteLength;
        const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
        for (let offset = 0; offset + 1 < view.byteLength; offset += 2) {
            if (Math.abs(view.getInt16(offset, true)) > 20) {
                this.lastOutputAt = Date.now();
                this.lastOutputEventIndex = this.events.length - 1;
                this.settings.onNonSilentOutput?.(this.lastOutputEventIndex, this.lastOutputAt);
                break;
            }
        }
    }

    private receive(event: VoiceSessionEvent): void {
        this.events.push(event);
        this.settings.onEvent?.(event);
        if (event.type === 'voice.error' && event.payload.fatal)
            this.failure = new Error('Voice session failed');
        if (event.type === 'voice.audio.delta') {
            assert(typeof event.payload.audio === 'string');
            this.receivedAudio(Buffer.from(event.payload.audio, 'base64'));
        }
        if (event.type === 'voice.session.media') {
            assert(this.settings.transport === 'webrtc');
            const grant = event.payload.grant as VoiceMediaGrant;
            this.roomOpening = this.openRoom(grant).catch(() => {
                this.failure = new Error('Voice media connection failed');
            });
        }
    }

    private async openRoom(grant: VoiceMediaGrant): Promise<void> {
        const { VoiceUpgradeCloudClient } = await import('../../kubernetes/voice/VoiceUpgradeCloudClient.js');
        this.room = new VoiceUpgradeCloudClient(grant, (bytes, pcm) => {
            this.settings.onRoomAudio?.(pcm);
            this.bytes += bytes;
            if (bytes > 0) {
                this.lastOutputAt = Date.now();
                this.lastOutputEventIndex = this.events.length;
            }
        }, () => {
        });
        await this.room.connect();
        this.session.mediaReady(grant.mediaGeneration);
    }
}
