export const META_VIDEO_PROVIDER_MODEL = 'muse-video-2.0';
export const META_VIDEO_MODEL = 'meta/' + META_VIDEO_PROVIDER_MODEL;
export const META_VIDEO_DURATION = { min: 4, max: 30, default: 10 };
export const META_VIDEO_RESOLUTION = '720p';
export const META_VIDEO_ASPECT_RATIOS = ['16:9', '9:16', '4:3', '3:4', '1:1', '21:9'] as const;

export const META_VIDEO_REFERENCE_LIMITS = {
  maxImages: 20,
  maxVideos: 5,
  maxAudio: 5,
  minVideoSeconds: 4,
  maxClipSeconds: 30,
  maxAudioBytes: 128 * 1024 ** 2,
  audioMimeTypes: ['audio/wav', 'audio/mpeg', 'audio/ogg', 'audio/mp4', 'audio/webm', 'audio/flac'],
  maxTotalBytes: 128 * 1024 ** 2,
  standaloneLastFrame: false,
};

// Continuations accept a previous clip in addition to the indexed references.
export const META_VIDEO_MAX_REFERENCES = META_VIDEO_REFERENCE_LIMITS.maxImages
  + META_VIDEO_REFERENCE_LIMITS.maxVideos + META_VIDEO_REFERENCE_LIMITS.maxAudio + 1;
