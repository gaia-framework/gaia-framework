import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import type {
  ConversationChunkStrategy,
  ConversationRecallCaseResult,
  ConversationRecallEvalCase,
  ConversationRecallMetrics,
  ConversationRecallMode,
  RankedConversationRecallChunk,
} from "./ConversationRecallEvalTypes.js";
import { buildConversationRecallChunks, TiktokenCounter } from "./ConversationChunker.js";
import { ConversationRecallLexicalIndex } from "./ConversationRecallLexicalIndex.js";
import {
  ConversationRecallSemanticIndex,
  OpenAIConversationRecallEmbeddingClient,
} from "./ConversationRecallSemanticIndex.js";
import { fuseConversationRecallRanks, suppressCoveredConversationRanges } from "./ConversationRecallRanker.js";
import { hydrateConversationRecallResults } from "./ConversationRecallHydrator.js";
import { isConversationRecallAcceptanceMet, scoreConversationRecall } from "./ConversationRecallScorer.js";
import { conversationRecallEvalCorpus } from "./conversationRecallEvalCorpus.js";
import { conversationRecallEvalCases } from "./conversationRecallEvalCases.js";
import { parseConversationRecallCliOptions, type ConversationRecallCliOptions } from "./ConversationRecallCli.js";

interface EvaluationReport {
  readonly strategy: ConversationChunkStrategy;
  readonly mode: ConversationRecallMode;
  readonly threshold: number;
  readonly metrics: ConversationRecallMetrics;
  readonly results: readonly ConversationRecallCaseResult[];
  readonly elapsedMs: number;
}

const DEVELOPMENT_THRESHOLDS = [0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6] as const;
const DEFAULT_THRESHOLD = 0.4;
const CANDIDATE_LIMIT = 24;

async function main(): Promise<void> {
  const options = parseConversationRecallCliOptions(process.argv.slice(2));
  const apiKey = process.env.OPENAI_API_KEY ?? process.env.OPENAI_API_SECRET_KEY;
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is required; configure it in the environment or ignored apps/backend/.env");
  }
  const cases = selectCases(options);
  const tokens = new TiktokenCounter();
  const embeddingClient = new OpenAIConversationRecallEmbeddingClient(apiKey);
  const reports: EvaluationReport[] = [];

  try {
    for (const strategy of options.strategies) {
      const chunks = buildConversationRecallChunks(conversationRecallEvalCorpus, strategy, tokens);
      const lexicalIndex = new ConversationRecallLexicalIndex(chunks);
      try {
        const semanticIndex = new ConversationRecallSemanticIndex(chunks, embeddingClient, options.model);
        const cachedCandidates = new Map<string, {
          lexical: readonly RankedConversationRecallChunk[];
          semantic: readonly RankedConversationRecallChunk[];
          latencyMs: number;
        }>();

        await semanticIndex.build();
        await semanticIndex.prepareQueries(cases.map(evalCase => evalCase.query));
        for (const evalCase of cases) {
          const startedAt = performance.now();
          const filters = filtersFor(evalCase);
          const lexical = lexicalIndex.search(evalCase.query, evalCase.userId, CANDIDATE_LIMIT, filters);
          const semantic = await semanticIndex.search(evalCase.query, evalCase.userId, CANDIDATE_LIMIT, -1, filters);
          cachedCandidates.set(evalCase.id, { lexical, semantic, latencyMs: performance.now() - startedAt });
        }

        const thresholds = options.threshold !== undefined
          ? [options.threshold]
          : options.split === "development" || options.split === "all"
            ? DEVELOPMENT_THRESHOLDS
            : [DEFAULT_THRESHOLD];
        for (const mode of options.modes) {
          const modeThresholds = mode === "lexical" ? [0] : thresholds;
          for (const threshold of modeThresholds) {
            const startedAt = performance.now();
            const results = cases.map(evalCase => evaluateCase(
              evalCase,
              cachedCandidates.get(evalCase.id)!,
              mode,
              threshold,
              tokens,
            ));
            reports.push({
              strategy,
              mode,
              threshold,
              metrics: scoreConversationRecall(results, chunks, semanticIndex.embeddingCount),
              results,
              elapsedMs: performance.now() - startedAt,
            });
          }
        }
      } finally {
        lexicalIndex.close();
      }
    }
  } finally {
    tokens.close();
  }

  const selected = selectBestReports(reports, options);
  if (options.json) {
    process.stdout.write(`${JSON.stringify(selected.map(serializableReport), null, 2)}\n`);
  } else {
    printReports(selected, options.verbose);
  }

  const bestHybrid = selected
    .filter(report => report.mode === "hybrid")
    .sort(compareReports)[0];
  if (bestHybrid && !isConversationRecallAcceptanceMet(bestHybrid.metrics)) {
    process.exitCode = 2;
  }
}

function evaluateCase(
  evalCase: ConversationRecallEvalCase,
  candidates: {
    lexical: readonly RankedConversationRecallChunk[];
    semantic: readonly RankedConversationRecallChunk[];
    latencyMs: number;
  },
  mode: ConversationRecallMode,
  threshold: number,
  tokens: TiktokenCounter,
): ConversationRecallCaseResult {
  const semantic = candidates.semantic.filter(candidate => candidate.score >= threshold);
  const ranked = mode === "lexical"
    ? candidates.lexical
    : mode === "semantic"
      ? semantic
      : fuseConversationRecallRanks(candidates.lexical, semantic, CANDIDATE_LIMIT);
  const merged = suppressCoveredConversationRanges(ranked, tokens);
  return {
    evalCase,
    rankedChunks: merged,
    hydratedResults: hydrateConversationRecallResults(merged, conversationRecallEvalCorpus, evalCase.userId, tokens),
    latencyMs: candidates.latencyMs,
  };
}

function selectCases(options: ConversationRecallCliOptions): readonly ConversationRecallEvalCase[] {
  const selected = conversationRecallEvalCases.filter(evalCase =>
    (options.split === "all" || evalCase.split === options.split)
    && (!options.caseId || evalCase.id === options.caseId));
  if (selected.length === 0) throw new Error("No evaluation cases matched the requested filters");
  return selected;
}

function filtersFor(evalCase: ConversationRecallEvalCase) {
  return {
    dateFrom: evalCase.dateFrom,
    dateTo: evalCase.dateTo,
    conversationId: evalCase.conversationId,
    excludeConversationId: evalCase.excludeConversationId,
  };
}

function selectBestReports(reports: readonly EvaluationReport[], options: ConversationRecallCliOptions): readonly EvaluationReport[] {
  if (options.threshold !== undefined || options.caseId) return reports;
  const grouped = new Map<string, EvaluationReport[]>();
  for (const report of reports) {
    const key = `${report.strategy}:${report.mode}`;
    grouped.set(key, [...(grouped.get(key) ?? []), report]);
  }
  return [...grouped.values()].map(group => [...group].sort(compareReports)[0]);
}

function compareReports(left: EvaluationReport, right: EvaluationReport): number {
  const leftSafety = left.metrics.forbiddenResultCount + left.metrics.unauthorizedResultCount
    + left.metrics.noMatchFalsePositiveCount + left.metrics.rankingConstraintViolationCount
    + left.metrics.budgetViolationCount;
  const rightSafety = right.metrics.forbiddenResultCount + right.metrics.unauthorizedResultCount
    + right.metrics.noMatchFalsePositiveCount + right.metrics.rankingConstraintViolationCount
    + right.metrics.budgetViolationCount;
  return leftSafety - rightSafety
    || right.metrics.criticalRecallAt5 - left.metrics.criticalRecallAt5
    || right.metrics.recallAt5 - left.metrics.recallAt5
    || right.metrics.meanReciprocalRank - left.metrics.meanReciprocalRank
    || right.metrics.sequenceWindowCoverage - left.metrics.sequenceWindowCoverage
    || right.threshold - left.threshold;
}

function printReports(reports: readonly EvaluationReport[], verbose: boolean): void {
  for (const report of [...reports].sort((left, right) => left.strategy.localeCompare(right.strategy) || left.mode.localeCompare(right.mode))) {
    const metrics = report.metrics;
    console.log(`\n${report.strategy} / ${report.mode} / threshold ${report.threshold.toFixed(2)}`);
    console.log(`  Recall@1 ${(metrics.recallAt1 * 100).toFixed(1)}% | Recall@5 ${(metrics.recallAt5 * 100).toFixed(1)}% | MRR ${metrics.meanReciprocalRank.toFixed(3)}`);
    console.log(`  Critical@5 ${(metrics.criticalRecallAt5 * 100).toFixed(1)}% | Coverage ${(metrics.sequenceWindowCoverage * 100).toFixed(1)}%`);
    console.log(`  Safety forbidden=${metrics.forbiddenResultCount} unauthorized=${metrics.unauthorizedResultCount} no-match=${metrics.noMatchFalsePositiveCount} rank=${metrics.rankingConstraintViolationCount} budget=${metrics.budgetViolationCount}`);
    console.log(`  Chunks ${metrics.chunkCount} | embeddings ${metrics.embeddingCount} | avg/max chunk tokens ${metrics.averageChunkTokens.toFixed(1)}/${metrics.maximumChunkTokens}`);
    if (verbose) {
      for (const result of report.results) {
        const ranking = result.hydratedResults.map(item => `${item.conversationId}:${item.startSequence}-${item.endSequence}`).join(", ") || "none";
        console.log(`    ${result.evalCase.id}: ${ranking}`);
      }
    }
  }
  const best = [...reports].filter(report => report.mode === "hybrid").sort(compareReports)[0];
  if (best) {
    console.log(`\nRecommended: --strategy ${best.strategy} --mode hybrid --threshold ${best.threshold}`);
    console.log(isConversationRecallAcceptanceMet(best.metrics) ? "Conversation Recall MVP acceptance passed." : "Conversation Recall is not ready; acceptance failed.");
  }
}

function serializableReport(report: EvaluationReport) {
  return {
    strategy: report.strategy,
    mode: report.mode,
    threshold: report.threshold,
    metrics: report.metrics,
    elapsedMs: report.elapsedMs,
    cases: report.results.map(result => ({
      id: result.evalCase.id,
      rankings: result.hydratedResults.map(item => ({
        conversationId: item.conversationId,
        startSequence: item.startSequence,
        endSequence: item.endSequence,
        tokenCount: item.tokenCount,
      })),
      latencyMs: result.latencyMs,
    })),
  };
}

function isMainModule(): boolean {
  return process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
}

if (isMainModule()) {
  await main();
}
