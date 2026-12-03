export function managedGitAuthorityUrl(base: string, operation: 'isolated-clone' | 'isolated-remote'): string {
  let end = base.length;
  while (end > 0 && base[end - 1] === '/') end--;
  return base.slice(0, end) + '/workspaces/github/' + operation;
}
