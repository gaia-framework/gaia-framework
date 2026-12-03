interface RealtimeEvent {
  type: string;
  transcript?: string;
  response?: { status?: string };
}

/** Sends a synthetic spoken question as a WebRTC audio track and records the remote answer. */
export class RealtimeAudioProbe {
  private readonly context = new AudioContext();
  private readonly outgoing = this.context.createMediaStreamDestination();
  private readonly events: RealtimeEvent[] = [];
  private readonly eventArrival = new EventTarget();
  private readonly chunks: Blob[] = [];
  private readonly playback = new Audio();
  private playbackStarted?: Promise<void>;
  private source?: AudioBufferSourceNode;
  private recorder?: MediaRecorder;

  constructor(private readonly peer: RTCPeerConnection) {
    peer.addTrack(this.outgoing.stream.getAudioTracks()[0], this.outgoing.stream);
    peer.addEventListener('track', event => {
      if (event.track.kind !== 'audio') return;

      const stream = new MediaStream([event.track]);
      // A playback sink drives Chromium's remote audio playout, even in headless acceptance.
      // Keep the physical speakers silent; the unmodified remote stream is recorded separately.
      this.playback.srcObject = stream;
      this.playback.volume = 0;
      this.playbackStarted = this.playback.play();
      void this.playbackStarted.catch(() => undefined);
      this.recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
      this.recorder.addEventListener('dataavailable', part => this.chunks.push(part.data));
      this.recorder.start();
    });
  }

  async prepare(): Promise<void> {
    const response = await fetch('/spoken-question.wav');
    if (!response.ok) throw new Error('Cannot load the synthetic spoken question');

    const buffer = await this.context.decodeAudioData(await response.arrayBuffer()).catch(() => {
      throw new Error('Cannot decode the supplied spoken-question WAV');
    });
    if (buffer.duration < 1 || buffer.duration > 30) throw new Error('Use a spoken fixture between 1 and 30 seconds');

    this.source = this.context.createBufferSource();
    this.source.buffer = buffer;
    this.source.connect(this.outgoing);
    await this.context.resume();
  }

  async run(channel: RTCDataChannel) {
    const receive = (message: MessageEvent<string>) => {
      this.events.push(JSON.parse(message.data) as RealtimeEvent);
      this.eventArrival.dispatchEvent(new Event('received'));
    };
    channel.addEventListener('message', receive);

    try {
      channel.send(JSON.stringify({
        type: 'session.update',
        session: { type: 'realtime', audio: { input: { turn_detection: null } } },
      }));
      await this.waitFor('session.updated');

      channel.send(JSON.stringify({ type: 'input_audio_buffer.clear' }));
      await this.waitFor('input_audio_buffer.cleared');
      await this.speak();
      // Let the last encoded audio packets arrive before committing the input buffer.
      await new Promise(resolve => setTimeout(resolve, 500));
      channel.send(JSON.stringify({ type: 'input_audio_buffer.commit' }));
      await this.waitFor('input_audio_buffer.committed');
      channel.send(JSON.stringify({ type: 'response.create' }));

      const completed = await this.waitFor('response.done');
      if (completed.response?.status !== 'completed') throw new Error('Realtime response did not complete');

      await this.waitFor('output_audio_buffer.stopped');
      await this.playbackStarted;
      await new Promise(resolve => setTimeout(resolve, 500));
      const transcript = (await this.waitFor('response.output_audio_transcript.done')).transcript;
      if (!transcript) throw new Error('Realtime response did not include an audio transcript');

      const stats = await this.peer.getStats();
      let sentBytes = 0;
      let receivedBytes = 0;
      stats.forEach(report => {
        if (report.kind !== 'audio') return;
        if (report.type === 'outbound-rtp') sentBytes += report.bytesSent ?? 0;
        if (report.type === 'inbound-rtp') receivedBytes += report.bytesReceived ?? 0;
      });

      if (!sentBytes || !receivedBytes) throw new Error(`Missing audio RTP: sent=${sentBytes}, received=${receivedBytes}`);

      return { transcript, sentBytes, receivedBytes, ...await this.finishRecording() };
    } finally {
      channel.removeEventListener('message', receive);
    }
  }

  private async speak(): Promise<void> {
    const source = this.source;
    if (!source) throw new Error('Spoken fixture was not prepared');

    await new Promise<void>(resolve => {
      source.onended = () => resolve();
      source.start();
    });
  }

  private waitFor(type: string): Promise<RealtimeEvent> {
    return new Promise<RealtimeEvent>((resolve, reject) => {
      const inspect = () => {
        if (this.events.some(event => event.type === 'error')) {
          cleanup();
          reject(new Error('Provider emitted a realtime error'));
          return;
        }
        const event = this.events.find(event => event.type === type);
        if (event) {
          cleanup();
          resolve(event);
        }
      };
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for ${type}`));
      }, 45_000);
      const cleanup = () => {
        clearTimeout(timeout);
        this.eventArrival.removeEventListener('received', inspect);
      };
      this.eventArrival.addEventListener('received', inspect);
      inspect();
    });
  }

  private async finishRecording() {
    const recorder = this.recorder;
    if (recorder?.state !== 'recording') throw new Error('Remote audio recording never started');

    await new Promise<void>(resolve => {
      recorder.addEventListener('stop', () => resolve(), { once: true });
      recorder.stop();
    });
    const recording = new Blob(this.chunks, { type: recorder.mimeType });
    const decoded = await this.context.decodeAudioData(await recording.arrayBuffer()).catch(() => {
      throw new Error(`Cannot decode remote audio recording (${recording.size} bytes)`);
    });
    const samples = decoded.getChannelData(0);
    let energy = 0;
    for (const sample of samples) energy += sample * sample;

    const recordingBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Cannot encode the received audio recording'));
      reader.onload = () => {
        if (typeof reader.result !== 'string') {
          reject(new Error('Expected an audio data URL'));
          return;
        }
        resolve(reader.result.split(',')[1]);
      };
      reader.readAsDataURL(recording);
    });
    return { recordingBase64, durationSeconds: decoded.duration, rms: Math.sqrt(energy / samples.length) };
  }

  async close(): Promise<void> {
    this.playback.pause();
    this.playback.srcObject = null;
    if (this.recorder?.state === 'recording') this.recorder.stop();
    this.source?.disconnect();
    this.outgoing.stream.getTracks().forEach(track => track.stop());
    await this.context.close();
  }
}
