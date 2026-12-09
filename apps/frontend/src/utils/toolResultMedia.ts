export type ToolResultMediaItem = {
  type: 'image' | 'audio' | 'video' | 'document' | 'file';
  mediaId: string;
  url: string;
  urlExpiresAt?: string;
  fileName?: string;
  mimeType?: string;
  fileSize?: number;
  generationModel?: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> => (
  value !== null && typeof value === 'object' && !Array.isArray(value)
);

const isToolResultMedia = (value: unknown): value is ToolResultMediaItem => (
  isRecord(value)
  && ['image', 'audio', 'video', 'document', 'file'].includes(String(value.type))
  && typeof value.mediaId === 'string' && value.mediaId.trim().length > 0
  && typeof value.url === 'string' && value.url.trim().length > 0
);

export const collectToolResultMedia = (value: unknown, items: ToolResultMediaItem[] = []): ToolResultMediaItem[] => {
  if (Array.isArray(value)) {
    value.forEach(entry => collectToolResultMedia(entry, items));
    return items;
  }
  if (!isRecord(value)) return items;
  if (isToolResultMedia(value)) items.push(value);
  Object.values(value).forEach(entry => collectToolResultMedia(entry, items));
  return items;
};
