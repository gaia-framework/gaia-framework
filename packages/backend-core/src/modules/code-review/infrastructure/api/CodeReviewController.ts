import { inject, injectable } from "inversify";
import type { Request, Response } from "express";
import { z } from "zod";
import type { AuthenticatedRequest } from "../../../../shared/types/authTypes.js";
import { RequestCodeReviewAppService } from "../../application/services/RequestCodeReviewAppService.js";
import { CodeReviewAdminAppService } from "../../application/services/CodeReviewAdminAppService.js";
import { CodeReviewTypes } from "../di/types.js";
import type { VerifiedGitHubActionsRequest } from "./GitHubActionsOidcMiddleware.js";
import { CodeReviewValidationError } from "../../domain/models/CodeReviewErrors.js";

const triggerBodySchema = z.object({
  pullRequestNumber: z.number().int().positive(),
  eventAction: z.string().min(1).max(64),
}).strict();

const reviewListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

@injectable()
export class CodeReviewController {
  constructor(
    @inject(CodeReviewTypes.RequestCodeReviewAppService)
    private readonly requestReviews: RequestCodeReviewAppService,
    @inject(CodeReviewTypes.CodeReviewAdminAppService)
    private readonly admin: CodeReviewAdminAppService,
  ) {}

  trigger = async (request: VerifiedGitHubActionsRequest, response: Response): Promise<void> => {
    try {
      if (!request.githubActionsIdentity) {
        response.status(401).json({ error: "Unauthorized" });
        return;
      }
      const body = triggerBodySchema.parse(request.body);
      const result = await this.requestReviews.request({
        identity: request.githubActionsIdentity,
        pullRequestNumber: body.pullRequestNumber,
        eventAction: body.eventAction,
      });
      if (!result.accepted) {
        response.status(202).json({ accepted: false, reason: result.reason });
        return;
      }
      response.status(202).json({
        accepted: true,
        reviewId: result.review?.id,
        status: result.review?.status,
        checkUrl: result.checkUrl,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        response.status(400).json({ error: "Invalid code-review trigger" });
        return;
      }
      if (error instanceof CodeReviewValidationError) {
        response.status(400).json({ error: error.message });
        return;
      }
      response.status(503).json({ error: "Code review is temporarily unavailable" });
    }
  };

  listInstallations = async (_request: Request, response: Response): Promise<void> => {
    try {
      response.json({ installations: await this.admin.listInstallations() });
    } catch {
      response.status(503).json({ error: "Code-review installations are temporarily unavailable" });
    }
  };

  reconcileInstallations = async (_request: Request, response: Response): Promise<void> => {
    try {
      response.json(await this.admin.reconcileInstallations());
    } catch {
      response.status(503).json({ error: "GitHub App installations are temporarily unavailable" });
    }
  };

  listRepositories = async (_request: Request, response: Response): Promise<void> => {
    try {
      response.json({ repositories: await this.admin.listRepositories() });
    } catch {
      response.status(503).json({ error: "Code-review repositories are temporarily unavailable" });
    }
  };

  listAccessibleRepositories = async (request: Request, response: Response): Promise<void> => {
    try {
      response.json({
        repositories: await this.admin.listAccessibleRepositories(String(request.params.installationId)),
      });
    } catch {
      response.status(503).json({ error: "GitHub repositories are temporarily unavailable" });
    }
  };

  saveRepository = async (request: AuthenticatedRequest, response: Response): Promise<void> => {
    try {
      if (!request.userId) {
        response.status(401).json({ error: "Unauthorized" });
        return;
      }
      await this.admin.saveRepository(request.body, request.userId);
      response.sendStatus(204);
    } catch (error) {
      if (error instanceof CodeReviewValidationError) {
        response.status(400).json({ error: error.message });
        return;
      }
      response.status(503).json({ error: "Code-review repository settings are temporarily unavailable" });
    }
  };

  listReviews = async (request: Request, response: Response): Promise<void> => {
    try {
      const { limit } = reviewListQuerySchema.parse(request.query);
      response.json({ reviews: await this.admin.listReviews(limit) });
    } catch (error) {
      if (error instanceof z.ZodError) {
        response.status(400).json({ error: "limit must be an integer from 1 through 100" });
        return;
      }
      response.status(503).json({ error: "Code reviews are temporarily unavailable" });
    }
  };

  cancel = async (request: Request, response: Response): Promise<void> => {
    try {
      const cancelled = await this.admin.cancel(String(request.params.reviewId));
      response.status(cancelled ? 204 : 404).send();
    } catch {
      response.status(503).json({ error: "Code review is temporarily unavailable" });
    }
  };

  rerun = async (request: Request, response: Response): Promise<void> => {
    try {
      const review = await this.admin.rerun(String(request.params.reviewId));
      response.status(202).json({ review });
    } catch (error) {
      if (error instanceof CodeReviewValidationError) {
        response.status(400).json({ error: error.message });
        return;
      }
      response.status(503).json({ error: "Code review is temporarily unavailable" });
    }
  };
}
