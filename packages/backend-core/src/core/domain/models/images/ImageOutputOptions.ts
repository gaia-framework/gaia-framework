export const imageQualities = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export const imageBackgrounds = ['auto', 'opaque', 'transparent'] as const;
export const imageOutputFormats = ['png', 'jpeg', 'webp', 'gif'] as const;

export interface ImageOutputOptions {
  quality?: typeof imageQualities[number];
  background?: typeof imageBackgrounds[number];
  outputFormat?: typeof imageOutputFormats[number];
  outputCompression?: number;
  frameCount?: number;
  frameDurationMs?: number;
}
export interface ImageOutputCapabilities {
  qualities?: readonly string[];
  backgrounds?: readonly string[];
  outputFormats?: readonly string[];
  outputCompression?: boolean;
  animation?: {
    minFrameCount: number;
    maxFrameCount: number;
    minFrameDurationMs: number;
    maxFrameDurationMs: number;
  };
  /** Ordered references may be named with this prefix and a one-based index. */
  referenceTagPrefix?: string;
  customSize?: {
    multiple: number;
    /** Round each edge up for the pixel budget only. The requested dimensions stay exact. */
    pixelRounding?: number;
    maxEdge: number;
    minPixels: number;
    maxPixels: number;
    maxAspectRatio: number;
  };
}

export class ImageOutputValidationError extends Error {
  constructor(message: string) { super(message); this.name = 'ImageOutputValidationError'; }
}

/** Opaque output controls are capability-driven; unsupported providers must not silently ignore them. */
export function validateImageOutputOptions(options: ImageOutputOptions, capabilities?: ImageOutputCapabilities): void {
  for (const [key, values] of [
    ['quality', capabilities?.qualities], ['background', capabilities?.backgrounds],
    ['outputFormat', capabilities?.outputFormats],
  ] as const) {
    if (options[key] !== undefined && !values?.includes(options[key]!)) {
      throw new ImageOutputValidationError(`The selected image model does not support this ${key}.`);
    }
  }
  const format = options.outputFormat ?? 'png';
  if (options.background === 'transparent' && format === 'jpeg') {
    throw new ImageOutputValidationError('JPEG output does not support transparent backgrounds.');
  }
  if (options.outputCompression !== undefined && (!capabilities?.outputCompression
    || !['jpeg', 'webp'].includes(format) || !Number.isInteger(options.outputCompression)
    || options.outputCompression < 0 || options.outputCompression > 100)) {
    throw new ImageOutputValidationError('Output compression must be an integer from 0 to 100 for JPEG or WebP.');
  }
  const animation = capabilities?.animation;
  if (options.frameCount !== undefined && (format !== 'gif' || !animation
    || !Number.isInteger(options.frameCount)
    || options.frameCount < animation.minFrameCount || options.frameCount > animation.maxFrameCount)) {
    throw new ImageOutputValidationError('Frame count is only supported for GIF output and must be an integer from 2 to 16.');
  }
  if (options.frameDurationMs !== undefined && (format !== 'gif' || !animation
    || !Number.isInteger(options.frameDurationMs)
    || options.frameDurationMs < animation.minFrameDurationMs
    || options.frameDurationMs > animation.maxFrameDurationMs)) {
    throw new ImageOutputValidationError('Frame duration is only supported for GIF output and must be an integer from 20 to 2000 milliseconds.');
  }
}

export function validateImageSize(size: string, sizes: readonly string[], custom?: ImageOutputCapabilities['customSize']): void {
  if (sizes.includes(size)) return;
  const match = /^(\d{1,5})x(\d{1,5})$/.exec(size);
  if (!custom || !match) throw new ImageOutputValidationError('The selected image model does not support this size.');
  const width = Number(match[1]), height = Number(match[2]);
  const unit = custom.pixelRounding ?? 1;
  const pixels = Math.ceil(width / unit) * Math.ceil(height / unit) * unit * unit;

  if (!width || !height || width % custom.multiple || height % custom.multiple
    || Math.max(width, height) > custom.maxEdge || Math.max(width, height) / Math.min(width, height) > custom.maxAspectRatio
    || pixels < custom.minPixels || pixels > custom.maxPixels) {
    throw new ImageOutputValidationError('Image dimensions exceed the selected model size limits.');
  }
}

/** Numeric reference labels are one-based and case-sensitive. Plain prompts remain valid. */
export function validateImageReferenceTags(prompt: string, count: number, prefix?: string): void {
  if (!prefix) return;

  for (const [, label, index] of prompt.matchAll(/(@[A-Za-z]+)(\d+)\b/g)) {
    if (label.toLowerCase() !== prefix.toLowerCase()) continue;
    if (count === 0) {
      throw new ImageOutputValidationError('Select reference images before using image tags.');
    }
    if (label !== prefix || index.startsWith('0') || Number(index) > count) {
      throw new ImageOutputValidationError(`Use ordered image tags starting at ${prefix}1 for the selected references.`);
    }
  }
}

/** Preserve legacy fingerprints when output controls are omitted or equivalent to their old defaults. */
export function imageOutputFingerprint(options: ImageOutputOptions): ImageOutputOptions | undefined {
  const normalized: ImageOutputOptions = {};
  if (options.quality && options.quality !== 'auto') normalized.quality = options.quality;
  if (options.background && options.background !== 'auto') normalized.background = options.background;
  if (options.outputFormat && options.outputFormat !== 'png') normalized.outputFormat = options.outputFormat;
  if (options.outputCompression !== undefined && options.outputCompression !== 100) normalized.outputCompression = options.outputCompression;
  if (options.frameCount !== undefined) normalized.frameCount = options.frameCount;
  if (options.frameDurationMs !== undefined) normalized.frameDurationMs = options.frameDurationMs;
  return Object.keys(normalized).length ? normalized : undefined;
}
