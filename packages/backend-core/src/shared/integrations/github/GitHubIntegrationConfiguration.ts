import { AppError } from '../../types/errorTypes.js';

export const GITHUB_OAUTH_FIELDS = ['clientId', 'clientSecret', 'redirectUri'] as const;
export const GITHUB_APP_OAUTH_FIELDS = ['clientId', 'clientSecret', 'oauthRedirectUri'] as const;

interface GitHubConfigurationReader {
  getOptionalBoolean(path: string): boolean | undefined;
  getOptionalString(path: string): string | undefined;
}

interface GitHubIntegrationMethods {
  oauth: boolean;
  appOAuth: boolean;
  appSigner: boolean;
  appLink: boolean;
  appInstall: boolean;
}

export function githubIntegrationMethods(config: GitHubConfigurationReader): GitHubIntegrationMethods {
  const enabled = config.getOptionalBoolean('integrations.github.enabled') === true;
  const configured = (field: string) => Boolean(config.getOptionalString(`integrations.github.${field}`)?.trim());
  const appOAuth = enabled && GITHUB_APP_OAUTH_FIELDS.every(field => configured(`app.${field}`));
  const appSigner = enabled && configured('app.appId')
    && (configured('app.privateKey') !== configured('app.privateKeyPath'));

  return {
    oauth: enabled && GITHUB_OAUTH_FIELDS.every(field => configured(`oauth.${field}`)),
    appOAuth,
    appSigner,
    appLink: appOAuth && appSigner,
    appInstall: appOAuth && appSigner && configured('app.appSlug'),
  };
}

export function requireGitHubIntegrationMethod(
  config: GitHubConfigurationReader,
  method: keyof GitHubIntegrationMethods,
): void {
  if (!githubIntegrationMethods(config)[method]) {
    throw new AppError(503, 'This GitHub authorization method is unavailable.', {
      code: 'integration_method_unavailable',
    });
  }
}
