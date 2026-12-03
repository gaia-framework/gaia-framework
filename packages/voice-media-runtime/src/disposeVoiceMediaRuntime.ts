import { setTimeout as delay } from 'node:timers/promises';
import { dispose } from '@livekit/rtc-node';

/** Call once after every session, track, room and peer has closed and released its handles. */
export async function disposeVoiceMediaRuntime(): Promise<void> {
  if (typeof global.gc !== 'function')
    throw new Error('The voice media worker requires Node --expose-gc for native shutdown');

  await dispose();

  // wrtc 0.10.0 RTP receiver finalizers must run while the N-API environment still exists.
  // Yield before each pass: native release callbacks can enqueue further wrapper finalizers.
  for (let pass = 0; pass < 10; pass++) {
    await delay(100);

    global.gc();
  }
}
