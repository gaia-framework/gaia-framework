import { BaseModelInfo } from '../models/BaseModelInfo.js';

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
