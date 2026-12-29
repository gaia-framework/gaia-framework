// Let Vite bundle the worklet with the app and version its URL with the rest of the release.
export async function loadMicrophone(context: AudioContext) {
  const { default: url } = await import('./CodeMicrophone.ts?worker&url');
  await context.audioWorklet.addModule(url);
}

export function openMicrophone() {
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
  });
}

// A visual level for the current 100 ms PCM block, independent of speech recognition.
export function inputLevel(samples: Int16Array) {
  let energy = 0;
  for (const sample of samples) energy += sample * sample;
  if (!energy) return 0;
  const decibels = 10 * Math.log10(energy / samples.length / 32768 ** 2);
  return Math.min(1, Math.max(0, (decibels + 60) / 48));
}
