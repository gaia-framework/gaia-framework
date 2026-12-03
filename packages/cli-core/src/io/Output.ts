export type OutputFormat = 'table' | 'json';

export function writeOutput(value: unknown, format: OutputFormat = 'table'): void {
  if (format === 'json') {
    process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
    return;
  }
  if (Array.isArray(value)) {
    console.table(value);
    return;
  }
  if (value && typeof value === 'object') {
    console.table([value]);
    return;
  }
  process.stdout.write(`${String(value)}\n`);
}

export function sanitizeCliError(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'The GAIA command failed.';
}
