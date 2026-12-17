export interface ImageOutputOptions {
  quality?: 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  background?: 'auto' | 'opaque' | 'transparent';
  outputFormat?: 'png' | 'jpeg' | 'webp' | 'gif';
  outputCompression?: number;
  frameCount?: number;
  frameDurationMs?: number;
}
export interface ImageOutputCapabilities {
  referenceTagPrefix?: string;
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
  customSize?: {
    multiple: number;
    maxEdge: number;
    minPixels: number;
    maxPixels: number;
    maxAspectRatio: number;
    pixelRounding?: number;
  };
}
