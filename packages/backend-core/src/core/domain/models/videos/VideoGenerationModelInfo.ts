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
    startFrameOnly?: boolean;
    automaticDuration?: boolean;
    renderModes?: ('fast' | 'quality')[];
    editPreservesDuration?: boolean;
    extensionVideoOnly?: boolean;
    extensionUsesFirstVideo?: boolean;
    audioAlwaysOn?: boolean;
    audioReferenceModes?: ('reference' | 'voice' | 'soundtrack')[];
    referenceTagStyle?: 'indexed';
    uploadPartBytes?: number;
    maxAudioUploadBytes?: number;
    maxVideoUploadBytes?: number;
    referenceLimits?: {
      maxImages: number;
      maxVideos: number;
      maxAudio: number;
      maxClipSeconds: number;
      minVideoSeconds?: number;
      maxAudioBytes?: number;
      audioMimeTypes?: readonly string[];
      maxTotalBytes?: number;
      clipLimitPerReference?: boolean;
      standaloneLastFrame: boolean;
    };
  };
}
