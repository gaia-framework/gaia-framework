export interface AudioProcessingService {
  /** Bounded local decode; never resolves remote resources or retains uploaded audio. */
  toTranscriptionWav?(audio: Buffer, signal: AbortSignal): Promise<Buffer>;
  streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer>;
  splitMp3(mp3Buffer: Buffer, segmentDuration?: number): Promise<Buffer[]>;
  convertToMp3Stream(inputStream: NodeJS.ReadableStream, options?: ConvertToMp3Options): NodeJS.ReadableStream;
  formatToWav(stream: NodeJS.ReadableStream): NodeJS.ReadableStream;
  floatTo16BitPCM(float32Array: Float32Array): Uint8Array;
  base64EncodePCM16(pcm16Array: Uint8Array): string;
}

export interface ConvertToMp3Options {
  channels?: number;
  sampleRate?: number;
  bitrate?: string;
}
