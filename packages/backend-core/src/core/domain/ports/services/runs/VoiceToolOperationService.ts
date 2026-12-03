export interface VoiceToolOperationService {
  begin(input: {
    runId: string;
    userId: string;
    functionName: string;
    providerCallId?: string
  }): Promise<string | undefined>;
  finish(id: string, state: 'completed' | 'uncertain' | 'not_executed'): Promise<void>;
}
