const DATA_IMAGE_PREFIX = /^data:image\//i;
const URL_PREFIX = /^(https?:|blob:|\/)/i;
const BASE64_CHARS = /^[A-Za-z0-9+/=\s]+$/;

export function isImageEditInputType(type: string) {
  return type === 'image/png' || type === 'image/jpeg' || type === 'image/webp';
}

export function paintedEditFileIssue(files: ReadonlyArray<{ type: string }>, hasSelection: boolean) {
  if (files.every(file => isImageEditInputType(file.type))) return;
  return hasSelection
    ? 'Painted edits require static PNG, JPEG, or WebP images. Remove incompatible files or clear the selection to send them in chat.'
    : 'To select an area, use only static PNG, JPEG, or WebP images. You can still send these attachments in chat.';
}

const isLikelyBase64 = (value: string) => {
  const normalized = value.trim();
  return normalized.length > 32 && BASE64_CHARS.test(normalized);
};

export const normalizeImageUrl = (urlOrData: string, mimeType = 'image/png') => {
  const value = urlOrData.trim();

  if (!value || DATA_IMAGE_PREFIX.test(value) || URL_PREFIX.test(value)) {
    return value;
  }

  if (!isLikelyBase64(value)) {
    return value;
  }

  const safeMimeType = mimeType.startsWith('image/') ? mimeType : 'image/png';
  return `data:${safeMimeType};base64,${value}`;
};
