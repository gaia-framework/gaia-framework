import { VideoGenerationModelInfo } from '../../../models/videos/VideoGenerationModelInfo.js';
import type {
  ResolvedVideoReference,
  VideoGenerationOptions,
  VideoGenerationContext,
} from '../../../models/videos/VideoGenerationRequest.js';

export interface VideoGenerationProvider {
  id: string;

  generateVideo(params: GenerateVideoParams): Promise<Uint8Array>;
  getModels(): VideoGenerationModelInfo[];
}

export interface GenerateVideoParams
  extends Omit<VideoGenerationOptions, 'references'>,
    VideoGenerationContext {
  prompt: string;
  model?: string;
  input_reference?: any;
  references?: ResolvedVideoReference[];
}
