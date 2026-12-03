export interface CodeReviewPromptBundle {
  readonly reviewInstructions: string;
  readonly verificationInstructions: string;
  readonly reportInstructions: string;
  readonly contentHash: string;
}
