// A call uses a dedicated 24 kHz AudioContext. Transfer 100 ms at a time.
class CodeMicrophone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.current = new Int16Array(2400);
    this.at = 0;
    this.recording = true;
    this.port.onmessage = () => {
      this.recording = false;
    };
  }

  process(inputs) {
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
