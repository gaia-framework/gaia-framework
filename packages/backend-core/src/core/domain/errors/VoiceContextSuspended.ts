/** Control flow, never a model-visible tool failure or evidence of external execution. */
export class VoiceContextSuspended extends Error {
  constructor(readonly taskId: string, readonly holdId: string, readonly question: string) {
    super(question);
    this.name = 'VoiceContextSuspended';
  }
}
