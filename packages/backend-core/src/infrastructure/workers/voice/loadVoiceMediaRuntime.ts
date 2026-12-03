export async function loadVoiceMediaRuntime() {
  if (typeof global.gc !== 'function')
    throw new Error('Native voice media requires Node --expose-gc. Use supervised hosting or start the inline backend with that flag.');

  try {
    return await import('@gaia-framework/voice-media-runtime');
  } catch (cause) {
    throw new Error('Native voice media is unavailable. Install @gaia-framework/voice-media-runtime and use a qualified Windows or Debian Node 24 runtime, or configure external media workers.', { cause });
  }
}
