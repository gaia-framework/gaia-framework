import type { LocalAudioTrack } from 'livekit-client';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BrowserVoiceRtcMedia } from '../dist/index.js';

function fixture() {
    const media = new BrowserVoiceRtcMedia({ state() {
        }, autoplayBlocked() {
        }, error() {
        } });
    const track: Pick<MediaStreamTrack, 'enabled'> & {
        readyState: MediaStreamTrackState;
    } = { enabled: false, readyState: 'live' };
    const microphone: MicrophoneFixture = {
        mediaStreamTrack: track, isMuted: true,
        async mute() {
            if (this.isMuted)
                return this;
            this.isMuted = true;
            track.enabled = false;
            return this;
        },
        async unmute() {
            if (!this.isMuted)
                return this;
            this.isMuted = false;
            track.enabled = true;
            return this;
        },
        stop() {
            track.enabled = false;
            track.readyState = 'ended';
        },
    };
    // Isolate the SDK's track semantics without native capture or a network room.
    Object.defineProperty(media, 'microphone', { value: microphone, writable: true });
    return { media, microphone, track };
}

test('reconnected capture resumes even when SDK unmute is a no-op', async () => {
    const { media, microphone, track } = fixture();
    await media.setReady(true);
    assert.equal(track.enabled, true);
    // This is the synchronous privacy gate used by the reconnecting room event.
    Object.defineProperty(media, 'ready', { value: false, writable: true });
    track.enabled = false;
    assert.equal(microphone.isMuted, false);
    await media.setReady(true);
    assert.equal(track.enabled, true);
    await media.close();
});

test('readiness cannot unmute a microphone the user muted', async () => {
    const { media, track } = fixture();
    await media.setMicrophoneMuted(false);
    assert.equal(track.enabled, false, 'capture stays gated before GAIA ready');
    await media.setReady(true);
    await media.setMicrophoneMuted(true);
    await media.setReady(false);
    await media.setReady(true);
    assert.equal(track.enabled, false);
    await media.close();
});

test('late unmute cannot enable capture after End Call', async () => {
    const { media, microphone, track } = fixture();
    let finish: () => void = () => assert.fail('Deferred unmute not initialized');
    microphone.unmute = () => new Promise<MicrophoneFixture>(resolve => {
        finish = () => {
            track.enabled = true;
            resolve(microphone);
        };
    });
    const starting = media.setReady(true);
    await media.close();
    finish();
    await starting;
    assert.equal(track.enabled, false);
    assert.equal(track.readyState, 'ended');
});

test('a user mute during pending readiness wins over the late unmute', async () => {
    const { media, microphone, track } = fixture();
    let finish: () => void = () => assert.fail('Deferred unmute not initialized');
    microphone.unmute = () => new Promise<MicrophoneFixture>(resolve => {
        finish = () => {
            microphone.isMuted = false;
            track.enabled = true;
            resolve(microphone);
        };
    });
    const starting = media.setReady(true);
    await media.setMicrophoneMuted(true);
    finish();
    await starting;
    assert.equal(track.enabled, false);
    await media.close();
});

interface MicrophoneFixture {
    mediaStreamTrack: Pick<MediaStreamTrack, 'enabled'> & {
        readyState: MediaStreamTrackState;
    };
    isMuted: LocalAudioTrack['isMuted'];
    mute(): Promise<MicrophoneFixture>;
    unmute(): Promise<MicrophoneFixture>;
    stop(): void;
}
