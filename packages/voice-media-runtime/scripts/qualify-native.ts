// No provider credentials, microphone hardware, or shared LiveKit rooms are used.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import wrtc from '@roamhq/wrtc';
import { AudioSource, AudioFrame, AudioResampler, dispose } from '@livekit/rtc-node';

if (typeof global.gc !== 'function')
    throw new Error('Qualification requires --expose-gc, matching the media worker');

await qualify();

for (let pass = 0; pass < 10; pass++) {
    await delay(100);
    global.gc!();
}

async function qualify() {
    const deadline = setTimeout(() => {
        console.error('Native qualification timed out');
        process.exit(1);
    }, 15000);
    const sender = new wrtc.RTCPeerConnection();
    const receiver = new wrtc.RTCPeerConnection();
    const source = new wrtc.nonstandard.RTCAudioSource();
    const track = source.createTrack();
    let sink: InstanceType<typeof wrtc.nonstandard.RTCAudioSink> | undefined;
    let frames = 0;
    let energy = 0;
    let timer: NodeJS.Timeout | undefined;
    const local = new AudioSource(24000, 1, 100);
    const resampler = new AudioResampler(48000, 24000, 1);
    try {
        assert.equal(Number(process.versions.node.split('.')[0]), 24, 'Qualification requires Node 24');
        receiver.ontrack = event => {
            sink = new wrtc.nonstandard.RTCAudioSink(event.track);
            sink.ondata = (frame: {
                samples: Int16Array;
            }) => {
                frames++;
                for (const sample of frame.samples)
                    energy += Math.abs(sample);
            };
        };
        sender.onicecandidate = ({ candidate }) => {
            if (candidate)
                void receiver.addIceCandidate(candidate).catch(() => {
                });
        };
        receiver.onicecandidate = ({ candidate }) => {
            if (candidate)
                void sender.addIceCandidate(candidate).catch(() => {
                });
        };
        sender.addTrack(track);
        await sender.setLocalDescription(await sender.createOffer());
        assert(sender.localDescription, 'Sender description missing');
        await receiver.setRemoteDescription(sender.localDescription);
        await receiver.setLocalDescription(await receiver.createAnswer());
        assert(receiver.localDescription, 'Receiver description missing');
        await sender.setRemoteDescription(receiver.localDescription);
        let position = 0;
        timer = setInterval(() => {
            const samples = Int16Array.from({ length: 480 }, () => Math.round(6000 * Math.sin(2 * Math.PI * 440 * position++ / 48000)));
            source.onData({ samples, sampleRate: 48000, bitsPerSample: 16, channelCount: 1, numberOfFrames: 480 });
        }, 10);
        const converted = resampler.push(new AudioFrame(new Int16Array(4800), 48000, 1, 4800));
        assert(converted.length > 0, 'LiveKit native resampler emits frames');
        await local.captureFrame(new AudioFrame(new Int16Array(240), 24000, 1, 240));
        local.clearQueue();
        await delay(1500);
        assert(frames > 20 && energy > 1000, 'Native peer transmits and decodes actual non-silent audio');
        console.log(JSON.stringify({ status: 'media_checks_passed', node: process.version, platform: process.platform, arch: process.arch,
            wrtc: '0.10.0', livekit: '1.0.0', frames, nonSilent: energy > 1000, queueMs: 100 }));
    }
    finally {
        clearInterval(timer);
        if (sink) {
            sink.ondata = null;
            sink.stop();
        }
        sender.onicecandidate = null;
        receiver.onicecandidate = null;
        receiver.ontrack = null;
        for (const item of receiver.getReceivers())
            item.track?.stop();
        track.stop();
        sender.close();
        receiver.close();
        resampler.close();
        await local.close();
        await dispose();
        // Native peer close posts teardown to the media threads. Allow it to settle before process exit.
        await delay(250);
        clearTimeout(deadline);
    }
}
