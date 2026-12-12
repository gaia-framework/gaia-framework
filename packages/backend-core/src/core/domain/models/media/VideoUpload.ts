export const DEFAULT_VIDEO_UPLOAD_BYTES = 1024 ** 3;
export const MAX_VIDEO_UPLOAD_BYTES = 1024 ** 3;
export const MAX_HOSTED_VIDEO_BYTES = 500_000_000;
export const UPLOAD_PART_BYTES = 8 * 1024 ** 2;
export const DEFAULT_AUDIO_UPLOAD_BYTES = 256 * 1024 ** 2;
export const DEFAULT_AUDIO_DURATION = 7200;

export function videoUploadLimit(configured?: number): number {
  return Math.min(configured ?? DEFAULT_VIDEO_UPLOAD_BYTES, MAX_VIDEO_UPLOAD_BYTES);
}
