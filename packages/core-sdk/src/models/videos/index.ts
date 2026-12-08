import type { MediaDto } from '../media';
import type { BaseModelInfo } from '../catalog';

export interface VideoReference {
  mediaId: string;
  role: 'reference' | 'firstFrame' | 'lastFrame';
}

export interface GenerateVideoParams {
  prompt: string;
  /** Whole seconds for Vidu models. Defaults to five when omitted. */
  duration?: number;
  model?: string;
  aspectRatio?: '16:9' | '9:16';
  resolution?: '360p' | '720p' | '1080p' | '4k';
  references?: VideoReference[];
}

export interface GenerateVideoResponse {
  videos: string[];
  media: MediaDto[];
}

export interface VideoGenerationModelInfo extends BaseModelInfo {
  type: 'video';
  capabilities?: {
    textToVideo: boolean;
    imageToVideo: boolean;
    referenceImages: boolean;
    firstLastFrames: boolean;
    aspectRatios: string[];
    resolutions: string[];
    maxReferences: number;
    videoEditing: boolean;
    videoExtension: boolean;
    durationControl: boolean;
    durationSeconds?: Record<'textToVideo' | 'imageToVideo', {
      min: number;
      max: number;
      default: number;
      allowedValues?: number[];
    }>;
  };
}
