export interface ParsedArgs {
  command: string[];
  options: Record<string, string | true>;
}

export function parseCliArgs(argv: string[]): ParsedArgs {
  const command: string[] = [];
  const options: Record<string, string | true> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (!item.startsWith("--")) {
      command.push(item);
      continue;
    }
    const key = item.slice(2);
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) {
      options[key] = true;
      continue;
    }
    options[key] = next;
    index += 1;
  }
  return { command, options };
}

export function readStringOption(options: Record<string, string | true>, name: string): string | undefined {
  const value = options[name];
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function readBooleanOption(options: Record<string, string | true>, name: string): boolean {
  return options[name] === true || options[name] === "true";
}
