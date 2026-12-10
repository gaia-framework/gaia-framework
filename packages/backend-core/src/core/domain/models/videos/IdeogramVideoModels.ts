import type { VideoGenerationOptions } from './VideoGenerationRequest.js';

type Ratio = NonNullable<VideoGenerationOptions['aspectRatio']>;
type Resolution = NonNullable<VideoGenerationOptions['resolution']>;

interface VideoProfile {
  name: string;
  duration: { min: number; max: number; default: number };
  ratios: Ratio[];
  resolutions: Resolution[];
  references: boolean;
  audio: boolean;
}

const widescreen: Ratio[] = ['16:9', '9:16', '1:1'];
const multiAspect: Ratio[] = [...widescreen, '21:9', '4:3', '3:4'];

export const ideogramVideoModels = new Map<string, VideoProfile>([
  ['ideogram/seedance-2-5', { name: 'Seedance 2.5', duration: { min: 4, max: 30, default: 5 },
    ratios: ['adaptive', ...multiAspect], resolutions: ['480p', '720p', '1080p', '4k'], references: true, audio: true }],
  ['ideogram/seedance-2', { name: 'Seedance 2.0', duration: { min: 4, max: 15, default: 5 },
    ratios: ['adaptive', ...multiAspect], resolutions: ['480p', '720p'], references: true, audio: true }],
  ['ideogram/kling-4', { name: 'Kling 4.0', duration: { min: 3, max: 30, default: 5 },
    ratios: widescreen, resolutions: ['720p', '1080p'], references: true, audio: false }],
  ['ideogram/kling-3-standard', { name: 'Kling v3 Standard', duration: { min: 3, max: 15, default: 5 },
    ratios: widescreen, resolutions: [], references: false, audio: true }],
  ['ideogram/minimax-h3', { name: 'MiniMax H3', duration: { min: 5, max: 15, default: 5 },
    ratios: multiAspect, resolutions: ['480p', '4k'], references: true, audio: false }],
]);
