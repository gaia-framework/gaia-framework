export interface TranscriptionService {
  transcribeAudioFromBuffer(
    audioBuffer: Buffer,
    audioAttachmentName?: string,
    serviceType?: 'Whisper' | 'Groq'
  ): Promise<string>;
  transcribeAudioFromStream(audioStream: NodeJS.ReadableStream): Promise<string>;
}
