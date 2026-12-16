import type { MediaDto } from '../media';
import type { BaseModelInfo } from '../catalog';

export type MusicFormat = 'mp3' | 'wav';

export interface MusicGenerationModelInfo extends Omit<BaseModelInfo, 'type'> {
  type: 'music';
  capabilities: {
    formats: MusicFormat[];
    audioReference: boolean;
    editing: boolean;
    minReferenceSeconds: number;
    maxReferenceSeconds: number;
    maxReferenceBytes: number;
    uploadPartBytes: number;
  };
}

export interface MusicCatalog {
  models: MusicGenerationModelInfo[];
  defaultModel: string;
}

export interface GenerateMusicParams {
  prompt: string;
  model?: string;
  format?: MusicFormat;
  /** Owned instrumental recording, mutually exclusive with editMediaId. */
  referenceMediaId?: string;
  /** Continue a song saved by the same music model. */
  editMediaId?: string;
}

export interface GenerateMusicResponse {
  media: MediaDto[];
  completionNotified?: boolean;
}
