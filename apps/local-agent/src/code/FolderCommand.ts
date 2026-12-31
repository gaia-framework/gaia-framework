import { parseArgs } from "node:util";
import { configureCodeFolder } from "@gaia-framework/local-agent";

const options = {
  "code-config": { type: "string" },
  "code-folder": { type: "string" },
  worktrees: { type: "string" },
  check: { type: "string" },
  image: { type: "string" },
  "expected-preview": { type: "string" },
  apply: { type: "boolean" },
  revoke: { type: "boolean" },
} as const;

export function isFolderCommand(args: string[]) {
  return args.some((arg) => ["--code-folder", "--apply", "--revoke", "--expected-preview"].includes(arg.split("=")[0]));
}

export async function runFolderCommand(args: string[]) {
  const { values, tokens } = parseArgs({ args, options, tokens: true, strict: true });
  const path = values["code-config"];
  const folder = values["code-folder"];
  if (!path || !folder || tokens.length !== Object.keys(values).length) {
    throw new Error("Specify --code-config and --code-folder exactly once, without repeated flags.");
  }
  if (values.apply && !values.revoke && !values.worktrees) {
    throw new Error("Select a private --worktrees folder before applying grants.");
  }
  const result = await configureCodeFolder(path, {
    folder,
    worktrees: values.worktrees,
    check: values.check,
    image: values.image,
    revoke: values.revoke,
    apply: values.apply,
    expectedPreview: values["expected-preview"],
  });
  console.log(JSON.stringify(result));
}
