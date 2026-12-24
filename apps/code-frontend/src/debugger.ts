import type { DebugState } from '@gaia-framework/code-preview-client';

export function scriptAllowed(extensions: readonly string[] | undefined, path: string) {
  return !!extensions?.some((ext) => path.endsWith(ext)) && relativeSource(path);
}

function relativeSource(path: string) {
  return (
    path.length <= 511 &&
    !/[\\:]/.test(path) &&
    path.split('/').every((segment) => !!segment && !['.', '..', '.git'].includes(segment.toLowerCase()))
  );
}

function selectedFrame(debug?: DebugState) {
  if (debug?.state !== 'paused') return;
  return debug.frames.find((f) => f.id === debug.frameId) ?? debug.frames[0];
}

export function pausedSource(debug?: DebugState) {
  const path = selectedFrame(debug)?.path;
  if (!path || path.endsWith('.dll') || !relativeSource(path)) return;
  return path;
}

export function position(debug?: DebugState, shown = debug?.path) {
  const frame = selectedFrame(debug);
  if (!frame || frame.path !== shown) return;
  return frame.line ?? debug?.line;
}
