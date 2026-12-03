export interface ConversationRecapEvalOptions {
  readonly runs: number;
  readonly caseId?: string;
  readonly split: "development" | "holdout" | "all";
  readonly verbose: boolean;
  readonly model: string;
}

export function parseConversationRecapEvalArgs(args: readonly string[]): ConversationRecapEvalOptions {
  let runs = 1;
  let caseId: string | undefined;
  let split: ConversationRecapEvalOptions["split"] = "all";
  let verbose = false;
  let model = "openai/gpt-6-astra";

  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (flag === "--verbose") {
      verbose = true;
      continue;
    }
    if (flag === "--runs") runs = Number(requireOptionValue(args, ++index, flag));
    else if (flag === "--case") caseId = requireOptionValue(args, ++index, flag);
    else if (flag === "--split") split = requireOptionValue(args, ++index, flag) as ConversationRecapEvalOptions["split"];
    else if (flag === "--model") model = requireOptionValue(args, ++index, flag);
    else throw new Error(`Unknown argument: ${flag}`);
  }

  if (![1, 3].includes(runs)) throw new Error("--runs must be 1 or 3");
  if (!["development", "holdout", "all"].includes(split)) {
    throw new Error("--split must be development, holdout, or all");
  }
  return { runs, ...(caseId ? { caseId } : {}), split, verbose, model };
}

function requireOptionValue(args: readonly string[], index: number, flag: string): string {
  const value = args[index];
  if (value === undefined || value.startsWith("--") || !value.trim()) {
    throw new Error(`${flag} requires a value`);
  }
  return value;
}
