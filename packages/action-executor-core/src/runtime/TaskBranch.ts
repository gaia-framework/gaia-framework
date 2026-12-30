/** A repository identifier, never a clone URL, path, or credential. */
export function validGithubDestination(name: unknown): name is string {
  return typeof name === 'string' && !/\.git$/i.test(name) &&
    /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/\w[A-Za-z0-9_.-]{0,99}$/.test(name);
}

/** Portable short Git branch names. Never accept a refspec, revision expression or the base. */
export function validTaskBranch(name: unknown, base: string): name is string {
  if (typeof name !== 'string' || name.length === 0 || name.length > 128) return false;
  if (name.toLowerCase() === base.toLowerCase() || /^(?:head$|refs\/|[a-f0-9]{40}$|[a-f0-9]{64}$)/i.test(name)) return false;
  return name.split('/').every(part =>
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(part) &&
    !part.includes('..') && !part.endsWith('.') && !/\.lock$/i.test(part) &&
    !/^(?:aux|prn|con|nul|lpt[0-9]|com[0-9])(?:\.|$)/i.test(part)
  );
}
