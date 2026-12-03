/** Per-command, per-stream bound shared by the workload and its supervising socket. */
export function shellOutputLimit(value = process.env.GAIA_WORKSPACE_MAX_OUTPUT_BYTES): number {
  const maximum = 1_048_576;
  if (value === undefined) return maximum;
  const bytes = Number(value);
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(bytes) || bytes > maximum) {
    throw new Error('Invalid isolated workspace shell output limit');
  }

  return bytes;
}

/** Keep the terminal response within the same UTF-8 budget as streamed shell output. */
export function boundShellResult(payload: unknown, maximum: number): void {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return;
  const result = payload as Record<string, unknown>;
  for (const stream of ['stdout', 'stderr'] as const) {
    const text = result[stream];
    if (typeof text !== 'string' || Buffer.byteLength(text) <= maximum) continue;
    const prefix = Buffer.from(text).subarray(0, maximum);
    // A byte limit may cut a multibyte character. Only return complete characters.
    result[stream] = new TextDecoder('utf-8', { ignoreBOM: true }).decode(prefix, { stream: true });
    result[stream + 'Truncated'] = true;
  }
}
