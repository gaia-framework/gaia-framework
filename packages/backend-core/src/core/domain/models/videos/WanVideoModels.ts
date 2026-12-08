const wan = {
  family: 'wan3' as const,
  maxImages: 10,
  maxVideos: 5,
  maxAudio: 5,
  maxClipSeconds: 15,
  maxDuration: 30,
  standaloneLastFrame: false,
};
const happyWan = {
  family: 'happywan' as const,
  maxImages: 50,
  maxVideos: 10,
  maxAudio: 10,
  maxClipSeconds: 45,
  maxDuration: 45,
  standaloneLastFrame: true,
};

export const wanVideoModels = new Map<
  string,
  (typeof wan | typeof happyWan) & { displayName: string }
>([
  ['alibaba/wan3.0-video', { ...wan, displayName: 'Wan 3.0' }],
  ['alibaba/wan3.0-video-prime', { ...wan, displayName: 'Wan 3.0 Prime' }],
  ['alibaba/happywan', { ...happyWan, displayName: 'HappyWan' }],
  ['alibaba/happywan-prime', { ...happyWan, displayName: 'HappyWan Prime' }],
]);

export const wanAspectRatios = ['adaptive', '16:9', '9:16', '1:1', '4:3', '3:4', '21:9'] as const;
export const wanResolutions = ['480p', '720p', '1080p'] as const;
