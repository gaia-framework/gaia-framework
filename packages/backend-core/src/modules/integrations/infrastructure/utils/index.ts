export function isAllowedRedirectUri(
  redirectUri: string,
  allowedUrls: string[]
): boolean {
  let target: URL;

  try {
    target = new URL(redirectUri);
  } catch {
    return false;
  }

  return allowedUrls.some(base => {
    let allowed: URL;
    try {
      allowed = new URL(base);
    } catch {
      return false;
    }

    // Protocol must always match
    if (target.protocol !== allowed.protocol) return false;

    // Custom schemes (gaia://, myapp://)
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      // If allowed URL specifies a host, require it
      if (allowed.hostname) {
        return target.hostname === allowed.hostname;
      }
      // Otherwise, protocol match is enough
      return true;
    }

    // HTTPS/HTTP: match origin (scheme + host + port)
    const targetPort =
      target.port || (target.protocol === "https:" ? "443" : "80");
    const allowedPort =
      allowed.port || (allowed.protocol === "https:" ? "443" : "80");

    return (
      target.hostname === allowed.hostname &&
      targetPort === allowedPort &&
      target.pathname === allowed.pathname
    );
  });
}

export function isAllowedIntegrationReturnUri(
  redirectUri: string,
  frontendAllowedUrls: string[],
  androidOAuthRedirectUris: string[],
): boolean {
  if (isExactAndroidIntegrationReturn(redirectUri, androidOAuthRedirectUris)) {
    return true;
  }
  return isAllowedRedirectUri(redirectUri, frontendAllowedUrls);
}

export function createAndroidIntegrationResultUri(
  redirectUri: string,
  provider: string,
  androidOAuthRedirectUris: string[],
): string {
  if (!isExactAndroidIntegrationReturn(redirectUri, androidOAuthRedirectUris)) {
    return redirectUri;
  }

  const target = new URL(redirectUri);
  target.searchParams.set('integrationProvider', provider);
  target.searchParams.set('integrationStatus', 'success');
  return target.toString();
}

function isExactAndroidIntegrationReturn(
  redirectUri: string,
  androidOAuthRedirectUris: string[],
): boolean {
  const allowed = androidOAuthRedirectUris.map(value =>
    value.replace('/oauth/native/android/callback', '/integrations/native/android/callback'));
  return allowed.includes(redirectUri);
}
