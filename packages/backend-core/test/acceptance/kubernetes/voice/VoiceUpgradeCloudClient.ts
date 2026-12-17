import { LiveKitVoiceRoom } from '@gaia-framework/voice-media-runtime';

export interface UpgradeMediaGrant {
    url: string;
    token: string;
    room: string;
    identity: string;
    assistantIdentity: string;
    assistantTrack: string;
    microphoneTrack: string;
    mediaGeneration: number;
}
/** Real RTC caller: microphone and received assistant PCM travel through Cloud. */
export class VoiceUpgradeCloudClient {
    private readonly room: LiveKitVoiceRoom;

    constructor(grant: UpgradeMediaGrant, receive: (nonSilentBytes: number, pcm: Uint8Array) => void, state: (value: string) => void) {
        this.room = new LiveKitVoiceRoom({ url: grant.url, token: grant.token, room: grant.room,
            identity: grant.identity, microphoneIdentity: grant.assistantIdentity,
            microphoneTrack: grant.assistantTrack, assistantTrack: grant.microphoneTrack }, {
            audio(pcm) {
                const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
                let nonSilent = 0;
                for (let offset = 0; offset < view.byteLength; offset += 2)
                    if (Math.abs(view.getInt16(offset, true)) > 100)
                        nonSilent += 2;
                receive(nonSilent, pcm);
            },
            state,
            dropped: samples => state(`dropped:${samples}`)
        });
    }

    async connect(): Promise<void> {
        await this.room.connect(AbortSignal.timeout(25000));
        this.room.setMicrophoneMuted(false);
    }

    append(pcm: Uint8Array): void {
        this.room.appendOutput(pcm);
    }

    async close(): Promise<void> {
        await this.room.close();
    }
}
