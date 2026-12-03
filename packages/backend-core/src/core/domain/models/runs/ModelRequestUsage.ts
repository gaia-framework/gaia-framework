/** Provider-reported totals for one physical model request. Missing values remain unknown. */
export interface ModelRequestUsage {
  inputTokens?: number;
  outputTokens?: number;
  /** Subsets of the totals, not additional consumption. */
  cachedInputTokens?: number;
  reasoningOutputTokens?: number;
  costMicroUnits?: number;
}
