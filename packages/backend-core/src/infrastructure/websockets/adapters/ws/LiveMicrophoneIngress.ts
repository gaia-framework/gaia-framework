import WebSocket from 'ws';

// Stop reading at about 320 ms of 24 kHz mono PCM. The receiver may still
// deliver the remainder of a TCP read that was already in progress.
const pauseBytes = 16 * 1024;
const resumeBytes = pauseBytes / 2;
const maxBytes = pauseBytes + 64 * 1024;
const maxFrames = 64;
const drainDeadlineMs = 1_500;

export interface VoiceInputLimit {
  binary: boolean;
  incomingBytes?: number;
  queuedBytes: number;
  queuedFrames: number;
  cause?: 'drain_timeout';
}

export class LiveMicrophoneIngress {
  private queuedBytes = 0;
  private queuedFrames = 0;
  private deadline?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly socket: WebSocket,
    private readonly reject: (limit: VoiceInputLimit) => void,
  ) {}

  admit(bytes: number): boolean {
    const { queuedBytes, queuedFrames } = this;

    if (bytes > 4_832 || queuedBytes + bytes > maxBytes || queuedFrames >= maxFrames) {
      this.reject({ binary: true, incomingBytes: bytes, queuedBytes, queuedFrames });

      return false;
    }

    this.queuedBytes += bytes;
    this.queuedFrames++;

    if (!this.deadline && this.queuedBytes >= pauseBytes) {
      this.socket.pause();
      this.deadline = setTimeout(() => {
        if (this.socket.readyState === WebSocket.OPEN)
          this.reject({ binary: true, cause: 'drain_timeout', queuedBytes: this.queuedBytes, queuedFrames: this.queuedFrames });
      }, drainDeadlineMs);
      this.deadline.unref();
    }

    return true;
  }

  release(bytes: number): void {
    this.queuedBytes -= bytes;
    this.queuedFrames--;

    if (this.deadline && this.queuedBytes <= resumeBytes) {
      this.dispose();

      if (this.socket.readyState === WebSocket.OPEN)
        this.socket.resume();
    }
  }

  dispose(): void {
    clearTimeout(this.deadline);
    this.deadline = undefined;
  }
}
