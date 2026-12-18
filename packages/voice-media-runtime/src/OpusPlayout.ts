import type { OpusDecoderHandle } from 'libopus-wasm';

interface AudioHeader {
  ssrc: number;
  sequenceNumber: number;
  timestamp: number;
}

/** Decode 48 kHz RTP timestamps into 24 kHz mono audio without adding a jitter buffer. */
export class OpusPlayout {
  private last?: { ssrc: number; sequence: number; nextTimestamp: number };

  constructor(
    private readonly decoder: OpusDecoderHandle,
    private readonly deliver: (audio: Uint8Array) => void
  ) {}

  receive({ ssrc, sequenceNumber, timestamp }: AudioHeader, payload: Uint8Array): void {
    const previous = this.last;
    if (previous?.ssrc === ssrc) {
      const step = (sequenceNumber - previous.sequence) & 0xffff;
      if (step === 0 || step >= 0x8000)
        return;

      // A timestamp jump alone can mean intentional silence. Conceal only a real
      // sequence gap, in multiples of 2.5 ms and bounded to 60 ms per packet.
      if (step > 1) {
        const missing = ((timestamp - previous.nextTimestamp) >>> 0) / 2;
        if (missing > 0 && missing <= 1440 && missing % 60 === 0)
          this.emit(this.decoder.decodePacketLoss(missing));
      }
    } else if (previous) {
      this.decoder.reset();
    }

    const samples = this.decoder.decode(payload);
    this.last = { ssrc, sequence: sequenceNumber, nextTimestamp: (timestamp + samples.length * 2) >>> 0 };
    this.emit(samples);
  }

  private emit(samples: Int16Array): void {
    this.deliver(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength).slice());
  }

  close(): void {
    this.decoder.free();
  }
}
