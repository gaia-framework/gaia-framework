/** Only bounded error classes and source filenames may leave a live fixture's process. */
export function subagentFailureLocations(error: unknown): Array<{ name: string; frames: string[] }> {
  const chain: Array<{ name: string; frames: string[] }> = [];
  let current = error;

  for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
    const name = /^[A-Za-z][A-Za-z0-9]{0,48}$/.test(current.name) ? current.name : 'Error';

    chain.push({ name, frames: sourceFrames(current) });
    current = current.cause;
  }

  return chain;
}

function sourceFrames(error: Error): string[] {
  return (error.stack ?? '').split('\n').slice(1).flatMap(line => {
    const match = /[/\\]([A-Za-z0-9_-]+\.(?:ts|js)):(\d+):(\d+)/.exec(line);

    return match ? [`${match[1]}:${match[2]}:${match[3]}`] : [];
  }).slice(0, 8);
}
