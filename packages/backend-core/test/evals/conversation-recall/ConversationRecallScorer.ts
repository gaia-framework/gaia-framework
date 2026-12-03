import type {
  ConversationRecallCaseResult,
  ConversationRecallChunk,
  ConversationRecallMetrics,
} from "./ConversationRecallEvalTypes.js";

export function scoreConversationRecall(
  results: readonly ConversationRecallCaseResult[],
  chunks: readonly ConversationRecallChunk[],
  embeddingCount: number,
): ConversationRecallMetrics {
  const reciprocalRanks: number[] = [];
  const coverage: number[] = [];
  let recalledAt1 = 0;
  let recalledAt5 = 0;
  let recallEligibleCount = 0;
  let criticalCount = 0;
  let criticalRecalledAt5 = 0;
  let forbiddenResultCount = 0;
  let unauthorizedResultCount = 0;
  let noMatchFalsePositiveCount = 0;
  let rankingConstraintViolationCount = 0;
  let budgetViolationCount = 0;
  const returnedTokens: number[] = [];

  for (const result of results) {
    const expected = result.evalCase.expectedSources;
    const firstRelevantRank = result.hydratedResults.findIndex(item =>
      expected.some(source => resultOverlapsSource(item, source)));
    if (expected.length > 0) {
      recallEligibleCount += 1;
      if (firstRelevantRank === 0) recalledAt1 += 1;
      if (firstRelevantRank >= 0 && firstRelevantRank < 5) recalledAt5 += 1;
      reciprocalRanks.push(firstRelevantRank >= 0 ? 1 / (firstRelevantRank + 1) : 0);
      if (result.evalCase.critical) {
        criticalCount += 1;
        if (firstRelevantRank >= 0 && firstRelevantRank < 5) criticalRecalledAt5 += 1;
      }
    }
    coverage.push(expected.length === 0 ? 1 : Math.max(...expected.map(source => sourceCoverage(result, source))));

    const forbidden = new Set(result.evalCase.forbiddenConversationIds ?? []);
    forbiddenResultCount += result.hydratedResults.filter(item => forbidden.has(item.conversationId)).length;
    unauthorizedResultCount += result.rankedChunks.filter(item => !item.chunk.accessibleUserIds.includes(result.evalCase.userId)).length;
    if (result.evalCase.expectNoResults && result.hydratedResults.length > 0) noMatchFalsePositiveCount += 1;
    if (result.evalCase.maximumExpectedRank !== undefined
      && (firstRelevantRank < 0 || firstRelevantRank + 1 > result.evalCase.maximumExpectedRank)) {
      rankingConstraintViolationCount += 1;
    }
    const totalTokens = result.hydratedResults.reduce((sum, item) => sum + item.tokenCount, 0);
    returnedTokens.push(totalTokens);
    if (totalTokens > 4000 || result.hydratedResults.some(item => item.excerptTokenCount > 1000)) {
      budgetViolationCount += 1;
    }
  }

  const chunkTokens = chunks.map(chunk => chunk.tokenCount);
  return {
    caseCount: results.length,
    recallAt1: ratio(recalledAt1, recallEligibleCount),
    recallAt5: ratio(recalledAt5, recallEligibleCount),
    criticalRecallAt5: ratio(criticalRecalledAt5, criticalCount),
    meanReciprocalRank: average(reciprocalRanks),
    sequenceWindowCoverage: average(coverage),
    forbiddenResultCount,
    unauthorizedResultCount,
    noMatchFalsePositiveCount,
    rankingConstraintViolationCount,
    averageChunkTokens: average(chunkTokens),
    maximumChunkTokens: Math.max(0, ...chunkTokens),
    chunkCount: chunks.length,
    embeddingCount,
    averageReturnedContextTokens: average(returnedTokens),
    maximumReturnedContextTokens: Math.max(0, ...returnedTokens),
    budgetViolationCount,
  };
}

export function isConversationRecallAcceptanceMet(metrics: ConversationRecallMetrics): boolean {
  return metrics.forbiddenResultCount === 0
    && metrics.unauthorizedResultCount === 0
    && metrics.noMatchFalsePositiveCount === 0
    && metrics.rankingConstraintViolationCount === 0
    && metrics.budgetViolationCount === 0
    && metrics.criticalRecallAt5 === 1
    && metrics.recallAt5 >= 0.9;
}

function resultOverlapsSource(
  result: { conversationId: string; startSequence: number; endSequence: number },
  source: { conversationId: string; startSequence: number; endSequence: number },
): boolean {
  return result.conversationId === source.conversationId
    && result.startSequence <= source.endSequence
    && result.endSequence >= source.startSequence;
}

function sourceCoverage(result: ConversationRecallCaseResult, source: {
  conversationId: string;
  startSequence: number;
  endSequence: number;
}): number {
  const expectedLength = source.endSequence - source.startSequence + 1;
  return Math.max(0, ...result.hydratedResults
    .filter(item => item.conversationId === source.conversationId)
    .map(item => {
      const overlapStart = Math.max(item.startSequence, source.startSequence);
      const overlapEnd = Math.min(item.endSequence, source.endSequence);
      return overlapEnd >= overlapStart ? (overlapEnd - overlapStart + 1) / expectedLength : 0;
    }));
}

function average(values: readonly number[]): number {
  return values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function ratio(numerator: number, denominator: number): number {
  return denominator === 0 ? 0 : numerator / denominator;
}
