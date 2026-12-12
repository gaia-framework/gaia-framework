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
  renderMode?: 'fast' | 'quality';
  aspectRatio?: 'adaptive' | '16:9' | '9:16' | '1:1' | '4:3' | '3:4' | '21:9' | '2:1' | '9:21';
  resolution?: '360p' | '480p' | '720p' | '1080p' | '1440p' | '4k';
  references?: VideoReference[];
}

export interface GenerateVideoResponse {
  /** True when the server has already created the completion notification. */
  completionNotified?: boolean;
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
    startFrameOnly?: boolean;
    automaticDuration?: boolean;
    renderModes?: ('fast' | 'quality')[];
    editPreservesDuration?: boolean;
    extensionVideoOnly?: boolean;
    referenceLimits?: {
      maxImages: number;
      maxVideos: number;
      maxAudio: number;
      maxClipSeconds: number;
      clipLimitPerReference?: boolean;
      standaloneLastFrame: boolean;
    };
  };
}
