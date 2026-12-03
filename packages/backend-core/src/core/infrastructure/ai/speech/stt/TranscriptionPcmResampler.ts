/** Streaming, windowed-sinc 24 kHz -> 16 kHz mono PCM16 conversion. */
export class TranscriptionPcmResampler {
  private readonly samples: number[] = [];
  private base = 0;
  private received = 0;
  private outputSamples = 0;
  private ended = false;
  private readonly radius = 32;

  append(pcm: Uint8Array): Uint8Array {
    if (this.ended || pcm.byteLength % 2) throw new Error('Invalid PCM resampling input');
    const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    for (let offset = 0; offset < pcm.byteLength; offset += 2) this.samples.push(view.getInt16(offset, true));
    this.received += pcm.byteLength / 2;
    return this.render(false);
  }

  flush(): Uint8Array {
    if (this.ended) return new Uint8Array();
    this.ended = true;
    return this.render(true);
  }

  private render(flush: boolean): Uint8Array {
    const output: number[] = [];
    const count = Math.floor(this.received * 2 / 3);
    while (this.outputSamples < count) {
      const position = this.outputSamples * 1.5;
      if (!flush && position + this.radius >= this.received) break;
      output.push(this.sample(position));
      this.outputSamples++;
    }
    const discard = Math.max(0, Math.floor(this.outputSamples * 1.5) - this.radius - this.base);
    this.samples.splice(0, discard);
    this.base += discard;
    const bytes = new Uint8Array(output.length * 2);
    const view = new DataView(bytes.buffer);
    output.forEach((sample, index) => view.setInt16(index * 2, Math.max(-32768, Math.min(32767, Math.round(sample))), true));
    return bytes;
  }

  private sample(position: number): number {
    let sum = 0;
    let weights = 0;
    for (let index = Math.ceil(position - this.radius); index <= Math.floor(position + this.radius); index++) {
      const distance = position - index;
      const sinc = distance === 0 ? 0.6 : Math.sin(Math.PI * 0.6 * distance) / (Math.PI * distance);
      const window = 0.5 + 0.5 * Math.cos(Math.PI * distance / this.radius);
      const weight = sinc * window;
      sum += (this.samples[index - this.base] ?? 0) * weight;
      weights += weight;
    }
    return sum / weights;
  }
}
