export const IntegrationApplicationTypes = {
  GoogleMailComposer: Symbol.for('GoogleMailComposer'),
  GithubAppInstallationRepository: Symbol.for("GithubAppInstallationRepository"),
  GithubAppInstallationSource: Symbol.for("GithubAppInstallationSource"),
  GithubAppInstallationAppService: Symbol.for("GithubAppInstallationAppService"),
  GitHubUserAccessGateway: Symbol.for("GitHubUserAccessGateway"),
  GitHubAppUserAuthorizationService: Symbol.for("GitHubAppUserAuthorizationService"),
} as const;
