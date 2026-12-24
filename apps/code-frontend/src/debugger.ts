import type { DebugState } from '@gaia-framework/code-preview-client';

export function scriptAllowed(extensions: readonly string[] | undefined, path: string) {
  return (
    !!extensions?.some((ext) => path.endsWith(ext)) &&
    path.length <= 511 &&
    !/[\\:]/.test(path) &&
    path.split('/').every((segment) => !!segment && !['.', '..', '.git'].includes(segment.toLowerCase()))
  );
}

export function position(debug?: DebugState, shown = debug?.path) {
  if (debug?.state !== 'paused') return;
  const frame = debug.frames.find((f) => f.id === debug.frameId) ?? debug.frames[0];
  if (!frame || frame.path !== shown) return;
  return frame.line ?? debug.line;
}
