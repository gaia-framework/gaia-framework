import logger from "../../utils/logger";

export type PlaybackResult = 'completed' | 'interrupted' | 'timed_out';

export class WebAudioPlayer {
  audioContext: AudioContext;
  playbackTime: number;
  activeSources: AudioBufferSourceNode[];
  private playbackWaiters: Array<(result: PlaybackResult) => void>;

  constructor() {
    this.audioContext = new (window.AudioContext || (window as any).webkitAudioContext)();
    logger.log(`Player AudioContext initialized with sample rate: ${this.audioContext.sampleRate} Hz`);
    this.playbackTime = this.audioContext.currentTime;
    this.activeSources = [];
    this.playbackWaiters = [];
  }

  playResampledBuffer(float32: Float32Array) {
    const audioBuffer = this.audioContext.createBuffer(1, float32.length, this.audioContext.sampleRate);
    const safeFloat32 = new Float32Array(float32);
    audioBuffer.copyToChannel(safeFloat32, 0);

    const source = this.audioContext.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.audioContext.destination);

    const now = this.audioContext.currentTime;
    if (this.playbackTime < now) {
      this.playbackTime = now;
    }
    source.start(this.playbackTime);
    this.activeSources.push(source);

    source.onended = () => {
      const index = this.activeSources.indexOf(source);
      if (index > -1) {
        this.activeSources.splice(index, 1);
      }

      this.resolvePlaybackWaitersIfIdle();
    };

    logger.log(`Scheduled audio chunk at time: ${this.playbackTime.toFixed(3)} seconds.`);
    this.playbackTime += audioBuffer.duration;
  }

  convertPCM16ToFloat32(pcm16: Int16Array) {
    const float32 = new Float32Array(pcm16.length);
    for (let i = 0; i < pcm16.length; i++) {
      let int = pcm16[i];
      if (!this.isLittleEndian()) {
        int = ((int & 0xff) << 8) | ((int >> 8) & 0xff);
      }
      float32[i] = int / 32768;
    }
    return float32;
  }

  isLittleEndian() {
    const buffer = new ArrayBuffer(2);
    new DataView(buffer).setInt16(0, 256, true);
    return new Int16Array(buffer)[0] === 256;
  }

  clear() {
    this.activeSources.forEach((source) => {
      try {
        source.stop();
      } catch (e) {
        logger.error('Error stopping source', e);
      }
    });

    this.activeSources = [];
    this.playbackTime = this.audioContext.currentTime;
    this.resolvePlaybackWaitersIfIdle('interrupted');
    logger.log('Playback time reset and active sources stopped.');
  }

  isPlayingAudio() {
    return this.activeSources.length > 0;
  }

  waitForPlaybackCompletion(maxWaitMs = 30000): Promise<PlaybackResult> {
    if (!this.isPlayingAudio()) {
      return Promise.resolve('completed');
    }

    return new Promise((resolve) => {
      let resolved = false;

      const finish = (result: PlaybackResult) => {
        if (resolved) {
          return;
        }

        resolved = true;
        if (waiter) {
          this.playbackWaiters = this.playbackWaiters.filter(candidate => candidate !== waiter);
        }
        resolve(result);
      };

      const timeoutId = window.setTimeout(() => {
        logger.warn('Timed out waiting for realtime audio playback completion.');
        finish('timed_out');
      }, maxWaitMs);

      const waiter = (result: PlaybackResult) => {
        window.clearTimeout(timeoutId);
        finish(result);
      };

      this.playbackWaiters.push(waiter);
      this.resolvePlaybackWaitersIfIdle();
    });
  }

  private resolvePlaybackWaitersIfIdle(result: PlaybackResult = 'completed') {
    if (this.activeSources.length > 0 || this.playbackWaiters.length === 0) {
      return;
    }

    const waiters = this.playbackWaiters;
    this.playbackWaiters = [];
    waiters.forEach(resolve => resolve(result));
  }
}
