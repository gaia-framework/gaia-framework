export interface YoutubeMediaService {
  getTranscript(videoUrlOrId: string): Promise<string | null>;
  downloadAudioStream(videoUrlOrId: string): Promise<NodeJS.ReadableStream>;
  getVideoId(videoUrlOrId: string): string;
}
