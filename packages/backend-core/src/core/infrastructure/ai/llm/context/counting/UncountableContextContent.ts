const mediaTypes = new Set([
  'input_image', 'input_file', 'input_audio', 'input_video', 'image_url', 'video_url',
  'file', 'image', 'audio', 'video', 'document', 'output_audio', 'image_generation_call',
  'computer_screenshot', 'item_reference',
  // Keep the original video reference and both exchanges out of tool-free summaries.
  'input_video_reference', 'video_metadata_call_output', 'video_read_call_output',
]);

function isMedia(value: Record<string, unknown>): boolean {
  return (typeof value.type === 'string' && mediaTypes.has(value.type))
    || value.inlineData !== undefined || value.fileData !== undefined;
}

/** Conservative retention: an exchange with opaque content must remain provider-native. */
export function hasUncountableContent(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;

  if (Array.isArray(value)) return value.some(hasUncountableContent);

  const record = value as Record<string, unknown>;

  return isMedia(record) || Object.values(record).some(hasUncountableContent);
}

/** Counting projection only. Never send this substitute in a generation request. */
export function contextWithoutMedia<T>(value: T): T {
  const serialized = JSON.stringify(value, (_key, entry: unknown) => {
    if (entry && typeof entry === 'object' && !Array.isArray(entry) && isMedia(entry as Record<string, unknown>)) {
      return '[media retained; token cost unknown]';
    }

    return entry;
  });

  return JSON.parse(serialized ?? 'null') as T;
}
