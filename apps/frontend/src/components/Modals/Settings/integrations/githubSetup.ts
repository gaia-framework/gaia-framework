const setupParam = 'githubSetup';
const pendingSetup = 'gaia.github.installationPicker';

// A tab-local hint for the UI only. The server is responsible for OAuth and link permissions.
export function githubSetupReturnUrl(redirectUri: string): string {
  try {
    const url = new URL(redirectUri);
    const id = crypto.randomUUID();
    sessionStorage.setItem(pendingSetup, id);
    url.searchParams.set(setupParam, id);

    return url.href;
  } catch {
    // Users with storage disabled can still choose List installations.
    return redirectUri;
  }
}

export function consumeGithubSetup(search: string) {
  const params = new URLSearchParams(search);
  const id = params.get(setupParam);

  if (id === null) return null;

  params.delete(setupParam);
  const cleanSearch = params.toString();

  try {
    if (id && sessionStorage.getItem(pendingSetup) === id) {
      sessionStorage.removeItem(pendingSetup);

      return { cleanSearch, requested: true };
    }
  } catch {
    // A storage policy may have changed while GitHub was open.
  }

  return { cleanSearch, requested: false };
}
