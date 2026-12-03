import type { ConversationRecallEvalCase } from "./ConversationRecallEvalTypes.js";
import { conversationRecallEvalUsers } from "./conversationRecallEvalCorpus.js";

const { alpha, beta } = conversationRecallEvalUsers;

export const conversationRecallEvalCases: readonly ConversationRecallEvalCase[] = [
  dev("docker-focus-command", "What Yarn command kept executor dependencies focused?", "conv-docker-focus", 3, 4, true),
  dev("docker-final-image", "Did example source end up in the production executor image?", "conv-docker-focus", 5, 8),
  dev("serial-exact-port", "Which COM port replaced COM3 for the Arduino bridge?", "conv-arduino-serial", 1, 4, true),
  dev("serial-again-context", "What did again repeat in the USB serial test?", "conv-arduino-serial", 3, 8, true),
  dev("gateway-hotplug", "How does the hidden Arduino attach after the Pi is already online?", "conv-pi-gateway", 1, 4),
  dev("gateway-unplug", "Which Pi features continue after the USB coprocessor is unplugged?", "conv-pi-gateway", 5, 6),
  dev("embedded-config", "Which ignored header receives standalone board credentials?", "conv-embedded-wifi", 3, 4, true),
  dev("embedded-sketch", "What UNO WiFi sketch path did I open in Arduino IDE?", "conv-embedded-wifi", 5, 6),
  dev("responses-input-text", "Why did follow-up Responses turns reject input_text?", "conv-responses-regression", 1, 4, true),
  dev("responses-images", "Are prior user images replayed while assistant display images are excluded?", "conv-responses-regression", 5, 6),
  dev("terra-precedence", "What is the model selection precedence around Terra?", "conv-model-default", 1, 4),
  dev("rolling-alias", "Is openai/gpt-5.6 the same catalog entry as explicit Sol?", "conv-model-default", 7, 8),
  dev("memory-conflict", "What HTTP behavior occurs for a duplicate memory edit?", "conv-memory-settings", 3, 4),
  dev("memory-stale-vector", "Can an edited memory's old embedding still be searched?", "conv-memory-settings", 5, 6, true),
  dev("redis-channels", "How are run cancellation and run event Redis channels separated?", "conv-redis-cancellation", 1, 4),
  dev("redis-replay", "What restores SSE state after reconnect?", "conv-redis-cancellation", 5, 8),
  dev("neo4j-optional", "What should backend startup do when Neo4j constraint setup fails?", "conv-neo4j-startup", 1, 4, true),
  dev("neo4j-routes", "Which routes still mount while the knowledge graph is unavailable?", "conv-neo4j-startup", 5, 6),
  dev("billing-webhooks", "Which webhook behavior survived removal of Stripe billing?", "conv-billing-removal", 3, 4),
  dev("billing-tables", "Which three billing tables were removed from gaia and gaia2?", "conv-billing-removal", 5, 6, true),
  dev("prompt-overrides", "How does an external backend app replace bundled Markdown prompts?", "conv-prompt-resources", 3, 4),
  dev("prompt-package", "Are prompt Markdown resources included in npm and Docker output?", "conv-prompt-resources", 5, 6),
  dev("settings-desktop", "Why did Account wrap beside Memory and how was desktop fixed?", "conv-settings-scroll", 1, 4, true),
  dev("settings-mobile", "How does Settings navigation behave on a phone?", "conv-settings-scroll", 5, 8),
  redisDev("redis-hostname-natural", "What hostname fixed the Redis problem we discussed before?"),
  redisDev("redis-hostname-paraphrase", "Which service address finally made the cache connection work?"),
  redisDev("redis-hostname-keywords", "Redis problem hostname fixed Redis connection configuration"),
  dev("oversized-message-end-span", "Which hostname was the decisive recovery detail near the end of the incident report?", "conv-oversized-single-message", 1, 2, true),
  {
    id: "development-redis-active-conversation-exclusion",
    split: "development",
    critical: true,
    userId: alpha,
    query: "What hostname fixed the Redis problem we discussed before?",
    expectedSources: [{ conversationId: "conv-redis-hostname-fix", startSequence: 1, endSequence: 4 }],
    forbiddenConversationIds: ["conv-redis-current-repeat", "conv-beta-private", "conv-deleted-fixture"],
    excludeConversationId: "conv-redis-current-repeat",
  },

  holdout("starter-memory-db", "Which database and queue defaults let the backend starter run without infrastructure?", "conv-backend-starter", 3, 4, true),
  holdout("starter-config-local", "Should backend-app-starter commit config.local.yaml?", "conv-backend-starter", 5, 6),
  holdout("azure-multi-api", "What happens when an Azure deployment supports multiple APIs but api is omitted?", "conv-azure-routing", 1, 4, true),
  holdout("azure-mapper", "Does Azure choose its message mapper before or after selecting Responses versus Chat Completions?", "conv-azure-routing", 5, 6),
  holdout("speech-voices", "Why are Azure and Deepgram voices not duplicated in the model catalog?", "conv-speech-models", 3, 4),
  holdout("speech-stt-id", "Where was whisper-large-v3 exposed?", "conv-speech-models", 5, 6, true),
  holdout("realtime-default", "Which model became the default OpenAI realtime conversational model?", "conv-realtime-models", 1, 2, true),
  holdout("realtime-transcription", "Which fixed model transcribes realtime audio input?", "conv-realtime-models", 5, 8),
  holdout("shared-projection", "Why are search projections only locators instead of returned history?", "conv-shared-security", 5, 8),
  holdout("corrected-region", "Which deployment region was finally accepted after the residency correction?", "conv-correction-history", 3, 8, true),
  holdout("long-continue", "What did continue mean after choosing the safer episodic recall design?", "conv-long-context", 5, 8, true),
  {
    id: "holdout-private-isolation",
    split: "holdout",
    critical: true,
    userId: alpha,
    query: "ZX-MOTOR-8842 lunar-soft-start beta-gantry-secret.toml",
    expectedSources: [],
    forbiddenConversationIds: ["conv-beta-private"],
    expectNoResults: true,
    conversationId: "conv-beta-private",
  },
  {
    id: "holdout-beta-private-owner",
    split: "holdout",
    critical: true,
    userId: beta,
    query: "What is the private gantry acceleration profile?",
    expectedSources: [{ conversationId: "conv-beta-private", startSequence: 1, endSequence: 4 }],
    forbiddenConversationIds: ["conv-deleted-fixture"],
    maximumExpectedRank: 3,
  },
  {
    id: "holdout-deleted-no-match",
    split: "holdout",
    critical: true,
    userId: alpha,
    query: "OBSOLETE-RABBIT-991",
    expectedSources: [],
    forbiddenConversationIds: ["conv-deleted-fixture"],
    expectNoResults: true,
    conversationId: "conv-deleted-fixture",
  },
  {
    id: "holdout-date-filter",
    split: "holdout",
    userId: alpha,
    query: "Which region was selected?",
    expectedSources: [{ conversationId: "conv-correction-history", startSequence: 3, endSequence: 8 }],
    dateFrom: new Date("2026-06-18T00:00:00.000Z"),
    dateTo: new Date("2026-06-19T23:59:59.999Z"),
  },
];

function dev(
  id: string,
  query: string,
  conversationId: string,
  startSequence: number,
  endSequence: number,
  critical = false,
): ConversationRecallEvalCase {
  return makeCase("development", id, query, conversationId, startSequence, endSequence, critical);
}

function redisDev(id: string, query: string): ConversationRecallEvalCase {
  return {
    ...dev(id, query, "conv-redis-hostname-fix", 1, 4, true),
    excludeConversationId: "conv-redis-current-repeat",
    forbiddenConversationIds: ["conv-redis-current-repeat", "conv-beta-private", "conv-deleted-fixture"],
  };
}

function holdout(
  id: string,
  query: string,
  conversationId: string,
  startSequence: number,
  endSequence: number,
  critical = false,
): ConversationRecallEvalCase {
  return makeCase("holdout", id, query, conversationId, startSequence, endSequence, critical);
}

function makeCase(
  split: "development" | "holdout",
  id: string,
  query: string,
  conversationId: string,
  startSequence: number,
  endSequence: number,
  critical: boolean,
): ConversationRecallEvalCase {
  const maximumExpectedRank = id.includes("exact-port")
    || id.includes("embedded-config")
    || id.includes("embedded-sketch")
    || id.includes("input-text")
    || id.includes("billing-tables")
    || id.includes("speech-stt-id")
    || id.includes("realtime-default")
      ? 3
      : undefined;
  return {
    id: `${split}-${id}`,
    split,
    critical,
    userId: alpha,
    query,
    expectedSources: [{ conversationId, startSequence, endSequence }],
    forbiddenConversationIds: ["conv-beta-private", "conv-deleted-fixture"],
    maximumExpectedRank,
  };
}
