import type {
  ConversationChunkStrategy,
  ConversationRecallMode,
  ConversationRecallSplit,
} from "./ConversationRecallEvalTypes.js";
import { CONVERSATION_RECALL_EMBEDDING_MODEL } from "./ConversationRecallSemanticIndex.js";

export interface ConversationRecallCliOptions {
  readonly model: string;
  readonly strategies: readonly ConversationChunkStrategy[];
  readonly modes: readonly ConversationRecallMode[];
  readonly split: ConversationRecallSplit | "all";
  readonly caseId?: string;
  readonly threshold?: number;
  readonly verbose: boolean;
  readonly json: boolean;
}

const ALL_STRATEGIES: readonly ConversationChunkStrategy[] = ["message", "turn", "window-600", "window-800"];
const ALL_MODES: readonly ConversationRecallMode[] = ["lexical", "semantic", "hybrid"];

export function parseConversationRecallCliOptions(args: readonly string[]): ConversationRecallCliOptions {
  let model = CONVERSATION_RECALL_EMBEDDING_MODEL;
  let strategies = [...ALL_STRATEGIES];
  let modes = [...ALL_MODES];
  let split: ConversationRecallSplit | "all" = "development";
  let caseId: string | undefined;
  let threshold: number | undefined;
  let verbose = false;
  let json = false;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    const value = args[index + 1];
    if (argument === "--verbose") verbose = true;
    else if (argument === "--json") json = true;
    else if (argument === "--model") { model = requireValue(argument, value); index += 1; }
    else if (argument === "--strategy") {
      const selected = requireValue(argument, value);
      strategies = selected === "all" ? [...ALL_STRATEGIES] : [requireStrategy(selected)];
      index += 1;
    } else if (argument === "--mode") {
      const selected = requireValue(argument, value);
      modes = selected === "all" ? [...ALL_MODES] : [requireMode(selected)];
      index += 1;
    } else if (argument === "--split") {
      const selected = requireValue(argument, value);
      if (selected !== "development" && selected !== "holdout" && selected !== "all") {
        throw new Error(`Invalid --split value: ${selected}`);
      }
      split = selected;
      index += 1;
    } else if (argument === "--case") { caseId = requireValue(argument, value); index += 1; }
    else if (argument === "--threshold") {
      threshold = Number(requireValue(argument, value));
      if (!Number.isFinite(threshold) || threshold < -1 || threshold > 1) {
        throw new Error("--threshold must be a finite number between -1 and 1");
      }
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  if (model !== CONVERSATION_RECALL_EMBEDDING_MODEL) {
    throw new Error(`Only ${CONVERSATION_RECALL_EMBEDDING_MODEL} is supported by this MVP`);
  }
  return { model, strategies, modes, split, caseId, threshold, verbose, json };
}

function requireValue(argument: string, value?: string): string {
  if (!value || value.startsWith("--")) throw new Error(`${argument} requires a value`);
  return value;
}

function requireStrategy(value: string): ConversationChunkStrategy {
  if (!ALL_STRATEGIES.includes(value as ConversationChunkStrategy)) throw new Error(`Invalid strategy: ${value}`);
  return value as ConversationChunkStrategy;
}

function requireMode(value: string): ConversationRecallMode {
  if (!ALL_MODES.includes(value as ConversationRecallMode)) throw new Error(`Invalid mode: ${value}`);
  return value as ConversationRecallMode;
}
