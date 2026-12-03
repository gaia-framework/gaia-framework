import { inject, injectable } from "inversify";
import type { NextFunction, Request, Response } from "express";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import type {
  GitHubActionsOidcVerifier,
  VerifiedGitHubActionsIdentity,
} from "../../application/ports/GitHubActionsOidcVerifier.js";
import { CodeReviewTypes } from "../di/types.js";
import { GitHubActionsOidcVerificationError } from "../auth/GitHubActionsOidcVerifierImpl.js";

export interface VerifiedGitHubActionsRequest extends Request {
  githubActionsIdentity?: VerifiedGitHubActionsIdentity;
}

@injectable()
export class GitHubActionsOidcMiddleware {
  constructor(
    @inject(CodeReviewTypes.GitHubActionsOidcVerifier)
    private readonly verifier: GitHubActionsOidcVerifier,
    @inject(SharedTypes.LoggerService)
    private readonly logger: LoggerService,
  ) {}

  authenticate = async (
    request: VerifiedGitHubActionsRequest,
    response: Response,
    next: NextFunction,
  ): Promise<void> => {
    let identity: VerifiedGitHubActionsIdentity;
    try {
      const authorization = request.header("authorization");
      if (authorization && authorization.length > 16_384) {
        response.status(401).json({ error: "Unauthorized" });
        return;
      }
      const match = /^Bearer ([^\s]+)$/.exec(authorization ?? "");
      if (!match) {
        response.status(401).json({ error: "Unauthorized" });
        return;
      }
      identity = await this.verifier.verify(match[1]);
    } catch (error) {
      const verificationError = error instanceof GitHubActionsOidcVerificationError
        ? error
        : new GitHubActionsOidcVerificationError("token_validation_failed");
      this.logger.warn("[GitHubActionsOidcMiddleware] OIDC authentication rejected", {
        category: verificationError.category,
        ...verificationError.safeMetadata,
      });
      response.status(401).json({ error: "Unauthorized" });
      return;
    }
    request.githubActionsIdentity = identity;
    next();
  };
}
