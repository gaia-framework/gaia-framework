import "../config/env.js";

type Command = "status" | "prepare-multitenancy" | "revoke-disallowed";

const command = process.argv[2];
if (!isCommand(command) || process.argv.length !== 3) {
  throw new Error("Expected one of: status, prepare-multitenancy, revoke-disallowed.");
}

const { runMicrosoftTenantOperationsCommand } = await import("@gaia-framework/backend-core");

try {
  const result = await runMicrosoftTenantOperationsCommand(command);
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(
    "Microsoft tenant operation failed:",
    error instanceof Error ? error.message : "Unexpected failure",
  );
  process.exitCode = 1;
}

function isCommand(value: string | undefined): value is Command {
  return value === "status"
    || value === "prepare-multitenancy"
    || value === "revoke-disallowed";
}
