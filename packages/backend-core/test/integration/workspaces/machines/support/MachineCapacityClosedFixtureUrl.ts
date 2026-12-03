const message = 'Dedicated loopback machine capacity fixture URL required';

/** Return only the independently supplied original URI after closing pg query/socket option channels. */
export function capacityFixtureUrl(input: unknown): string {
  if (typeof input !== 'string' || input.length > 4096 || hasForbiddenCharacter(input)) throw new Error(message);
  let parsed: URL;
  try { parsed = new URL(input); } catch { throw new Error(message); }
  assertEndpoint(parsed);
  if (input.includes('?') || input.includes('#')) throw new Error(message);
  return input;
}

function hasForbiddenCharacter(input: string): boolean {
  for (const character of input) {
    const code = character.codePointAt(0)!;
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

function assertEndpoint(parsed: URL): void {
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) throw new Error(message);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) throw new Error(message);
  if (parsed.pathname !== '/gaia_machine_capacity_closed') throw new Error(message);
  if (parsed.port && !(Number(parsed.port) >= 1 && Number(parsed.port) <= 65535)) throw new Error(message);
}
