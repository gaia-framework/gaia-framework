import { openScene } from '../src/components/Chat/Voice/rig/scene';
import type { Frame } from '../src/components/Chat/Voice/rig/mountRig';

export type Assets = { model: string; thread: string };
export type Result = { ready?: boolean; error?: boolean; frame?: Record<string, unknown> };

function unpack(data: string) {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

// The native WebView never has to grant local file or network access to the worker.
export function player(report: (result: Result) => void) {
  let scene: Awaited<ReturnType<typeof openScene>> | undefined;
  let disposed = false;
  const lost = () => { if (!disposed) report({ error: true }); };
  return {
    async start(canvas: OffscreenCanvas | HTMLCanvasElement, data: Assets) {
      try {
        canvas.addEventListener('webglcontextlost', lost);
        scene = await openScene(canvas, unpack(data.model), unpack(data.thread), '', frame => report({ frame }));
        if (disposed) scene.dispose();
        else report({ ready: true });
      } catch { lost(); }
    },
    draw(frame: Frame) {
      try { scene?.draw(frame); } catch { lost(); }
    },
    dispose() {
      disposed = true;
      scene?.dispose();
    },
  };
}

if (typeof document === 'undefined') {
  const app = player(result => self.postMessage(result));
  self.onmessage = ({ data }: MessageEvent<{ canvas: OffscreenCanvas; assets: Assets } | Frame | 'stop'>) => {
    if (data === 'stop') {
      app.dispose();
      self.postMessage({ closed: true });
    } else if ('canvas' in data) void app.start(data.canvas, data.assets);
    else app.draw(data);
  };
}
