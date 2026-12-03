class RecordProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.voiceState = undefined;
    this.port.onmessage = event => {
      if (event.data === 'transcription.flush') this.port.postMessage('transcription.flushed');
      if (event.data?.type === 'voice.capture.state') this.voiceState = event.data;
    };
  }
  process(inputs) {
    // inputs[0][0] is a Float32Array of audio data for the first channel
    const input = inputs[0];
    if (input && input[0]) {
      const channelData = input[0]; // Float32Array of PCM samples
      // Send the raw PCM float32 data to the main thread
      if (this.voiceState) this.port.postMessage({ generation: this.voiceState.generation,
        pcm: this.voiceState.muted ? new Float32Array(channelData.length) : channelData });
      else this.port.postMessage(channelData);
    }
    return true; // Keep processor alive
  }
}

registerProcessor('record-processor', RecordProcessor);
