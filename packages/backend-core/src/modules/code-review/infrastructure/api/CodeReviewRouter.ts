import { Router } from "express";
import { inject, injectable } from "inversify";
import { SharedTypes } from "../../../../shared/di/types.js";
import type {
  AuthenticationMiddleware,
  AuthorizationMiddleware,
} from "../../../../shared/http/HttpMiddleware.js";
import { CodeReviewTypes } from "../di/types.js";
import { CodeReviewController } from "./CodeReviewController.js";
import { GitHubActionsOidcMiddleware } from "./GitHubActionsOidcMiddleware.js";

@injectable()
export class CodeReviewRouter {
  readonly router = Router();

  constructor(
    @inject(CodeReviewTypes.CodeReviewController)
    private readonly controller: CodeReviewController,
    @inject(CodeReviewTypes.GitHubActionsOidcMiddleware)
    private readonly oidc: GitHubActionsOidcMiddleware,
    @inject(SharedTypes.AuthMiddleware)
    private readonly auth: AuthenticationMiddleware,
    @inject(SharedTypes.AdminAuthorizationMiddleware)
    private readonly adminAuthorization: AuthorizationMiddleware,
  ) {
    this.router.post("/triggers/github-actions", this.oidc.authenticate, this.controller.trigger);
    this.router.use("/admin", this.auth.authenticate, this.adminAuthorization.authorize);
    this.router.get("/admin/installations", this.controller.listInstallations);
    this.router.post("/admin/installations/reconcile", this.controller.reconcileInstallations);
    this.router.get(
      "/admin/installations/:installationId/repositories",
      this.controller.listAccessibleRepositories,
    );
    this.router.get("/admin/repositories", this.controller.listRepositories);
    this.router.put("/admin/repositories/:repositoryId", (request, _response, next) => {
      request.body = { ...request.body, repositoryId: request.params.repositoryId };
      next();
    }, this.controller.saveRepository);
    this.router.get("/admin/reviews", this.controller.listReviews);
    this.router.post("/admin/reviews/:reviewId/cancel", this.controller.cancel);
    this.router.post("/admin/reviews/:reviewId/rerun", this.controller.rerun);
  }
}
