// The live provider sends continuous 24 kHz PCM16, including while the
// user is thinking. Preserve speech and internal pauses at their original timing.
// Store only a short lead and tail, without changing live playback timing.
const bytesPerSecond = 48_000;
const padding = bytesPerSecond * 0.12;
const idleBoundary = bytesPerSecond * 30;
export const maxClip = bytesPerSecond * 180;

export class ReplyAudio {
  private chunks: Buffer[] = [];
  private size = 0;
  private silence = 0;
  private quiet = 0;

  append(pcm: Buffer) {
    // A caption can finish just before the audio tail. Without a boundary
    // that tail and several minutes of background PCM consume the entire
    // next recording. Only discard idle audio, never slice continuous speech.
    if (this.hasSignal(pcm)) {
      this.quiet = 0;
    } else {
      this.quiet += pcm.length;
      if (this.quiet >= idleBoundary) {
        this.chunks = [];
        this.size = 0;
        this.silence = padding;
        this.quiet = idleBoundary;
        return;
      }
    }
    if (this.size > maxClip) return;

    let first = 0;
    while (first < pcm.length && pcm[first] === 0) first++;
    if (first === pcm.length) {
      this.silence = Math.min(maxClip + 1, this.silence + first);
      return;
    }

    // Include both bytes of the first and last audible sample.
    first -= first % 2;
    let end = pcm.length;
    while (pcm[end - 1] === 0) end--;
    end += end % 2;

    const gap = this.silence + first;
    const prefix = this.size ? gap : Math.min(gap, padding);
    this.size += prefix + end - first;
    if (this.size > maxClip) {
      this.chunks = [];
      return;
    }

    if (prefix) this.chunks.push(Buffer.alloc(prefix));
    this.chunks.push(pcm.subarray(first, end));
    this.silence = pcm.length - end;
  }

  private hasSignal(pcm: Buffer) {
    for (let i = 0; i + 1 < pcm.length; i += 2) {
      if (Math.abs(pcm.readInt16LE(i)) > 64) return true;
    }
    return false;
  }

  take() {
    if (!this.chunks.length) {
      this.clear();
      return;
    }

    const tail = Math.min(this.silence, padding, maxClip - this.size);
    if (tail) this.chunks.push(Buffer.alloc(tail));
    const pcm = Buffer.concat(this.chunks, this.size + tail);
    this.clear();
    return pcm;
  }

  clear() {
    this.chunks = [];
    this.size = 0;
    this.silence = 0;
    this.quiet = 0;
  }
}
