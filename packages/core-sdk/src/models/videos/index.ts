import type { MediaDto } from '../media';
import type { BaseModelInfo } from '../catalog';

export interface VideoReference {
  mediaId: string;
  role: 'reference' | 'firstFrame' | 'lastFrame';
}

export interface GenerateVideoParams {
  prompt: string;
  model?: string;
  operation?: 'generate' | 'edit' | 'extend';
  duration?: number;
  audio?: boolean;
  aspectRatio?: 'adaptive' | '16:9' | '9:16' | '1:1' | '4:3' | '3:4' | '21:9';
  resolution?: '360p' | '480p' | '720p' | '1080p' | '4k';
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
    maxDuration?: number;
    outputAudio?: boolean;
    editPreservesDuration?: boolean;
    extensionVideoOnly?: boolean;
    referenceLimits?: {
      maxImages: number;
      maxVideos: number;
      maxAudio: number;
      maxClipSeconds: number;
      standaloneLastFrame: boolean;
    };
  };
}
