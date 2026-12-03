import "../config/env.js";

type Feature = "knowledge" | "memory" | "conversation-recall";
type Command = "status" | "reindex" | "rollback" | "indexes";

const parsed = parseArguments(process.argv.slice(2));
const { runEmbeddingOperationsCommand } = await import("@gaia-framework/backend-core");

try {
  const result = await runEmbeddingOperationsCommand(parsed);
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error("Embedding operation failed:", error instanceof Error ? error.message : "Unexpected failure");
  process.exitCode = 1;
}

function parseArguments(args: string[]): { command: Command; feature?: Feature; profile?: string } {
  const [commandValue, ...options] = args;
  if (!isCommand(commandValue)) throw new Error("Expected one of: status, reindex, rollback, indexes reconcile.");
  if (commandValue === "indexes") {
    if (options.length !== 1 || options[0] !== "reconcile") throw new Error("Expected: indexes reconcile.");
    return { command: "indexes" };
  }

  const values = new Map<string, string>();
  for (let index = 0; index < options.length; index += 2) {
    const name = options[index];
    const value = options[index + 1];
    if (!name || !value || !["--feature", "--profile"].includes(name) || values.has(name)) throw new Error("Invalid or duplicate embedding command option.");
    if (value.length > 128 || value.startsWith("--")) throw new Error("Invalid embedding command option value.");
    values.set(name, value);
  }
  if (commandValue === "status") {
    if (values.size !== 0) throw new Error("The status command accepts no options.");
    return { command: "status" };
  }
  const feature = values.get("--feature");
  if (!isFeature(feature)) throw new Error("A valid --feature is required.");
  if (commandValue === "reindex") {
    const profile = values.get("--profile");
    if (!profile || values.size !== 2) throw new Error("Reindex requires --feature and --profile.");
    return { command: "reindex", feature, profile };
  }
  if (values.size !== 1) throw new Error("Rollback accepts only --feature.");
  return { command: "rollback", feature };
}

function isCommand(value: string | undefined): value is Command {
  return value === "status" || value === "reindex" || value === "rollback" || value === "indexes";
}

function isFeature(value: string | undefined): value is Feature {
  return value === "knowledge" || value === "memory" || value === "conversation-recall";
}
