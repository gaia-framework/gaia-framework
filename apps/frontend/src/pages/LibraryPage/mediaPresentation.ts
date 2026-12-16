import type { MediaDto } from '@gaia-framework/browser-sdk';

export const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[index]}`;
};

export const IMAGE_UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

export function imageUploadError(file: File) {
  if (!IMAGE_UPLOAD_TYPES.includes(file.type) && (file.type || !/\.(png|jpe?g|webp)$/i.test(file.name))) {
    return 'Choose a PNG, JPEG, or WebP image.';
  }
  if (!file.size) return 'Empty images cannot be uploaded.';
  if (file.size > 20 * 1024 * 1024) return 'Images must be 20 MB or smaller.';
  return undefined;
}

function isStorageName(fileName?: string) {
  return /^(?:\d+-)?[a-f\d]{40,}(?:\.[a-z\d]+)?$/i.test(fileName ?? '');
}

export function mediaTitle(item: MediaDto, maxLength = 80) {
  if (item.type === 'audio' && item.metadata?.music === true && typeof item.metadata.songTitle === 'string') {
    const title = item.metadata.songTitle.trim();
    if (title) return title.length > maxLength ? title.slice(0, maxLength).trimEnd() + '…' : title;
  }
  const prompt = item.prompt?.trim();
  const promptTitle = prompt && prompt.length > maxLength ? `${prompt.slice(0, maxLength).trimEnd()}…` : prompt;
  if (item.origin === 'generated' && promptTitle) return promptTitle;
  if (isStorageName(item.fileName)) return promptTitle || `Saved ${item.type}`;
  return item.fileName || promptTitle || item.type;
}
