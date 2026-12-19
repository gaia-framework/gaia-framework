// Use arrival time, never a client clock. Allow a few packets of scheduling
// jitter and a large key frame, but never build up a video queue behind audio.
export class VideoStreamBudget {
  private frames = 6;
  private bytes = 256 * 1024;
  private last = 0;

  admit(fps: number, base64Length: number, now = performance.now()): boolean {
    const elapsed = Math.max(0, now - this.last) / 1000;
    this.last = now;
    const burst = Math.max(1, Math.min(6, Math.ceil(fps / 5)));
    this.frames = Math.min(burst, this.frames + Math.min(fps, 60) * elapsed);
    this.bytes = Math.min(256 * 1024, this.bytes + 320 * 1024 * elapsed);

    if (this.frames < 1 || this.bytes < base64Length)
      return false;

    this.frames--;
    this.bytes -= base64Length;
    return true;
  }
}
