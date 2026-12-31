declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

declare function registerProcessor(name: string, processor: typeof AudioWorkletProcessor): void;

// A call uses a dedicated 24 kHz AudioContext. Transfer 100 ms at a time.
class CodeMicrophone extends AudioWorkletProcessor {
  private current = new Int16Array(2400);
  private at = 0;
  private recording = true;

  constructor() {
    super();
    this.port.onmessage = () => {
      this.recording = false;
    };
  }

  process(inputs: Float32Array[][]) {
    const channel = inputs[0]?.[0];
    if (!channel || !this.recording) return this.recording;
    for (const value of channel) {
      this.current[this.at++] = Math.min(32767, Math.max(-32768, Math.round(value * 32768)));
      if (this.at === this.current.length) {
        this.port.postMessage(this.current, [this.current.buffer]);
        this.at = 0;
        this.current = new Int16Array(2400);
      }
    }
    return true;
  }
}
registerProcessor('code-microphone', CodeMicrophone);
