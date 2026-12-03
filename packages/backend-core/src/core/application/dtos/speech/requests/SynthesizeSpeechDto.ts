export interface SynthesizeSpeechDto {
  text: string;
  voiceName: string;
  platform?: string;
  model?: string;
  instructions?: string;
}