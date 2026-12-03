export interface VoiceTextPolicy {
  readonly instructions: string;
  readonly taskInstructions: string;
  count(text: string): number;
  truncate(text: string, tokens: number): string;
}
