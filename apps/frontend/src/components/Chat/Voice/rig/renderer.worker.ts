import { openScene } from './scene';
import type { Frame } from './mountRig';

async function open(canvas: OffscreenCanvas, url: string) {
  const [model, thread] = await Promise.all(
    ['companion.glb', 'thread.bin'].map(async (name) => {
      const response = await fetch(url + name);
      if (!response.ok) throw new Error('Missing companion asset');
      return response.arrayBuffer();
    }),
  );
  return openScene(canvas, model, thread, url, state => self.postMessage(state));
}

type Init = { canvas: OffscreenCanvas; url: string };
let player: Awaited<ReturnType<typeof open>> | undefined;
const fail = () => self.postMessage({ failed: true });
self.onmessage = async (event: MessageEvent<Init | Frame | 'dispose'>) => {
  const message = event.data;
  try {
    if (message === 'dispose') {
      player?.dispose();
      self.postMessage({ closed: true });
    } else if ('canvas' in message) {
      message.canvas.addEventListener('webglcontextlost', fail);
      // Acknowledge startup before fetching assets and compiling shaders.
      self.postMessage({ loading: true });
      player = await open(message.canvas, message.url);
      self.postMessage({ ready: true });
    } else player?.draw(message);
  } catch {
    fail();
  }
};
