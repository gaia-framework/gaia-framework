import { markdownTree } from './markdownTree';

self.onmessage = ({ data }: MessageEvent<string>) => {
  try {
    self.postMessage(markdownTree(data));
  } catch {
    self.postMessage(null);
  }
};
