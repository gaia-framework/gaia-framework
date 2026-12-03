export async function resampleBuffer(
  buffer: Float32Array,
  inputSampleRate: number,
  outputSampleRate: number
) {
  if (inputSampleRate === outputSampleRate) return buffer;

  const offlineContext = new OfflineAudioContext(1, Math.ceil(buffer.length * outputSampleRate / inputSampleRate), outputSampleRate);
  const sourceBuffer = offlineContext.createBuffer(1, buffer.length, inputSampleRate);
  sourceBuffer.copyToChannel(new Float32Array(buffer), 0, 0);

  const source = offlineContext.createBufferSource();
  source.buffer = sourceBuffer;
  source.connect(offlineContext.destination);
  source.start(0);

  const renderedBuffer = await offlineContext.startRendering();
  return renderedBuffer.getChannelData(0);
}

export function floatTo16BitPCM(float32Array: Float32Array) {
  const pcm16Array = new Uint8Array(float32Array.length * 2);
  for (let i = 0; i < float32Array.length; i++) {
    let s = Math.max(-1, Math.min(1, float32Array[i]));
    s = s < 0 ? s * 0x8000 : s * 0x7FFF;
    pcm16Array[i * 2] = s & 0xFF;
    pcm16Array[i * 2 + 1] = (s >> 8) & 0xFF;
  }
  return pcm16Array;
}
