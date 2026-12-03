import { inject, injectable } from "inversify";
import type {
  CodeReviewGitHubInstallation,
  CodeReviewGitHubInstallationService,
} from "../../modules/code-review/application/ports/CodeReviewGitHubInstallationService.js";
import { IntegrationApplicationTypes } from "../../modules/integrations/application/di/types.js";
import { GithubAppInstallationAppService } from "../../modules/integrations/application/services/providers/GithubAppInstallationAppService.js";

@injectable()
export class IntegrationCodeReviewGitHubInstallationService
implements CodeReviewGitHubInstallationService {
  constructor(
    @inject(IntegrationApplicationTypes.GithubAppInstallationAppService)
    private readonly installations: GithubAppInstallationAppService,
  ) {}

  record(installation: CodeReviewGitHubInstallation): Promise<void> {
    return this.installations.record(installation);
  }

  requireActive(appProfile: string, installationId: string) {
    return this.installations.requireActive(appProfile, installationId);
  }

  requireRepositoryAccess(appProfile: string, owner: string, repository: string) {
    return this.installations.requireRepositoryAccess(appProfile, owner, repository);
  }

  list(appProfile: string) {
    return this.installations.list(appProfile);
  }

  reconcile(appProfile: string) {
    return this.installations.reconcile(appProfile);
  }
}
