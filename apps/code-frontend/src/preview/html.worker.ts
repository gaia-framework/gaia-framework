import { staticPage } from './staticHtml';

self.onmessage = ({ data }: MessageEvent<{ path: string; text: string }>) => {
  try {
    self.postMessage(staticPage(data.path, data.text));
  } catch {
    self.postMessage(null);
  }
};
