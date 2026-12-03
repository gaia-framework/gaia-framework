const IMAGE_DATA_URL_PATTERN = /^data:image\/[a-z0-9.+-]+;base64,/i;
const CAPTURE_IMAGE_DATA_URL_PATTERN = /^data:(image\/[a-z0-9.+-]+);base64,(.*)$/is;

export interface ProviderInlineImage {
  readonly mimeType: string;
  readonly data: string;
}

export function normalizeProviderImageUrl(value: string): string {
  if (/^https?:\/\//i.test(value) || IMAGE_DATA_URL_PATTERN.test(value)) {
    return value;
  }
  return `data:image/png;base64,${value}`;
}

export function parseProviderInlineImage(value: string): ProviderInlineImage {
  const match = CAPTURE_IMAGE_DATA_URL_PATTERN.exec(value);
  if (match) {
    return { mimeType: match[1].toLowerCase(), data: match[2] };
  }
  return { mimeType: "image/png", data: value };
}
