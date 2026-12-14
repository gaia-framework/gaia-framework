export type CompanionQuestion = {
  type: 'choice';
  name: 'mood' | 'gesture' | 'face' | 'delivery' | 'style' | 'sequence';
  instructions: string;
  choices: Array<{ value: string; description: string }>;
};

export interface CompanionModel {
  choose(input: string, questions: CompanionQuestion[], userId: string, signal: AbortSignal): Promise<unknown>;
}
