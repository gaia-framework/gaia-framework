import type { BaseModelInfo } from '../../../models/models/BaseModelInfo.js';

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

export interface GenerateMusicParams {
  model: string;
  prompt: string;
  format: MusicFormat;
  signal: AbortSignal;
  reference?: { bytes: Uint8Array; mimeType: string };
  continuation?: string;
}

export interface GeneratedMusic {
  bytes: Uint8Array;
  mimeType: string;
  songText?: string;
  /** Opaque provider state scoped to the saved track. Never expose to clients or models. */
  continuation?: string;
}

export interface MusicGenerationProvider {
  readonly id: string;
  getModels(): MusicGenerationModelInfo[];
  generateMusic(params: GenerateMusicParams): Promise<GeneratedMusic>;
}

export class MusicGenerationFailure extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
    readonly uncertain = false,
  ) {
    super(message);
  }
}
