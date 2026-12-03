const DATA_IMAGE_PREFIX = /^data:image\//i;
const URL_PREFIX = /^(https?:|blob:|\/)/i;
const BASE64_CHARS = /^[A-Za-z0-9+/=\s]+$/;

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