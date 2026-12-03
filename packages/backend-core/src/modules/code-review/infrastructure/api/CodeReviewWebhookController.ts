import { inject, injectable } from "inversify";
import type { Request, Response } from "express";
import { Webhooks } from "@octokit/webhooks";
import { z } from "zod";
import type { GitHubAppProfileResolver } from "../../../../shared/integrations/github/GitHubAppProfile.js";
import { SharedTypes } from "../../../../shared/di/types.js";
import type { CodeReviewGitHubInstallationService } from "../../application/ports/CodeReviewGitHubInstallationService.js";
import type { CodeReviewRuntimeConfig } from "../../application/ports/CodeReviewRuntimeConfig.js";
import { CodeReviewTypes } from "../di/types.js";
import {
  CodeReviewCheckRerunRejectedError,
  RerunCodeReviewFromCheckAppService,
} from "../../application/services/RerunCodeReviewFromCheckAppService.js";

const safeProviderNumberSchema = z.number().int().positive().refine(Number.isSafeInteger);
const providerIdSchema = z.union([safeProviderNumberSchema, z.string().regex(/^\d+$/)]).transform(String);

const githubInstallationSchema = z.object({
  id: z.union([safeProviderNumberSchema, z.string().regex(/^\d+$/)]),
  account: z.object({
    id: z.union([safeProviderNumberSchema, z.string().regex(/^\d+$/)]),
    login: z.string().min(1),
    type: z.string().optional(),
  }),
  repository_selection: z.enum(["all", "selected"]),
  permissions: z.record(z.string(), z.string()).optional(),
  created_at: z.string().datetime({ offset: true }).optional(),
  updated_at: z.string().datetime({ offset: true }).optional(),
  suspended_at: z.string().datetime({ offset: true }).nullable().optional(),
});

const installationEventSchema = z.object({
  action: z.string().min(1),
  installation: githubInstallationSchema,
});

const installationRepositoriesEventSchema = z.object({
  installation: githubInstallationSchema,
});

const checkRunActionSchema = z.object({ action: z.string().min(1) });

const checkRunEventSchema = z.object({
  action: z.enum(["rerequested", "requested_action"]),
  check_run: z.object({
    id: providerIdSchema,
    name: z.literal("GAIA Code Review"),
    external_id: z.string().min(1).max(128),
    head_sha: z.string().regex(/^[a-f0-9]{40}$/i),
    app: z.object({ id: providerIdSchema }),
  }),
  repository: z.object({
    id: providerIdSchema,
    full_name: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
  }),
  installation: z.object({ id: providerIdSchema }),
  requested_action: z.object({ identifier: z.string() }).optional(),
});

class CodeReviewWebhookUnauthorizedError extends Error {}

@injectable()
export class CodeReviewWebhookController {
  constructor(
    @inject(SharedTypes.GitHubAppProfileResolver)
    private readonly profiles: GitHubAppProfileResolver,
    @inject(CodeReviewTypes.CodeReviewGitHubInstallationService)
    private readonly installations: CodeReviewGitHubInstallationService,
    @inject(CodeReviewTypes.CodeReviewRuntimeConfig)
    private readonly runtime: CodeReviewRuntimeConfig,
    @inject(CodeReviewTypes.RerunCodeReviewFromCheckAppService)
    private readonly reruns: RerunCodeReviewFromCheckAppService,
  ) {}

  handle = async (request: Request, response: Response): Promise<void> => {
    if (!this.runtime.isEnabled()) {
      response.status(404).send();
      return;
    }
    try {
      const verified = await this.verifyRequest(request);
      await this.dispatchEvent(verified.event, verified.payload, verified.appId, request);
      response.sendStatus(202);
    } catch (error) {
      if (error instanceof CodeReviewWebhookUnauthorizedError) {
        response.status(401).send("Unauthorized");
        return;
      }
      if (error instanceof CodeReviewCheckRerunRejectedError) {
        response.sendStatus(202);
        return;
      }
      if (error instanceof z.ZodError || error instanceof SyntaxError) {
        response.status(400).send("Invalid webhook request");
        return;
      }
      response.status(503).send("Code review is temporarily unavailable");
    }
  };

  private async verifyRequest(request: Request): Promise<{ event: string; payload: unknown; appId: string }> {
    const signature = request.header("x-hub-signature-256");
    const event = request.header("x-github-event");
    if (!signature || !event || !Buffer.isBuffer(request.body)) {
      throw new SyntaxError("Invalid webhook request");
    }
    const profile = await this.profiles.resolve(this.runtime.appProfile());
    if (!profile.webhookSecret) throw new Error("Code-review webhook secret is not configured");
    const body = request.body.toString("utf8");
    if (!await new Webhooks({ secret: profile.webhookSecret }).verify(body, signature)) {
      throw new CodeReviewWebhookUnauthorizedError();
    }
    return { event, payload: JSON.parse(body), appId: profile.appId };
  }

  private async dispatchEvent(event: string, payload: unknown, appId: string, request: Request): Promise<void> {
    if (event === "installation") {
      await this.applyInstallationEvent(installationEventSchema.parse(payload));
      return;
    }
    if (event === "installation_repositories") {
      await this.applyRepositorySelectionEvent(installationRepositoriesEventSchema.parse(payload));
      return;
    }
    if (event === "check_run") await this.applyCheckRunEvent(payload, appId, request);
  }

  private async applyCheckRunEvent(payload: unknown, appId: string, request: Request): Promise<void> {
    const action = checkRunActionSchema.parse(payload).action;
    if (action !== "requested_action" && action !== "rerequested") return;
    const deliveryId = request.header("x-github-delivery");
    if (!deliveryId || deliveryId.length > 128) throw new SyntaxError("Invalid webhook request");
    const check = checkRunEventSchema.parse(payload);
    if (check.action === "requested_action" && check.requested_action?.identifier !== "gaia_rereview") return;
    if (check.check_run.app.id !== appId) return;
    await this.reruns.rerun({
      deliveryId,
      eventAction: check.action,
      sourceReviewId: check.check_run.external_id,
      checkRunId: check.check_run.id,
      repositoryId: check.repository.id,
      repositoryName: check.repository.full_name,
      installationId: check.installation.id,
      sourceHeadRevision: check.check_run.head_sha.toLowerCase(),
    });
  }

  private async applyInstallationEvent(payload: z.infer<typeof installationEventSchema>): Promise<void> {
    const installation = payload.installation;
    const status = resolveInstallationStatus(payload.action);
    const now = new Date();
    const occurredAt = installation.updated_at ? new Date(installation.updated_at) : now;
    await this.installations.record(Object.freeze({
      appProfile: this.runtime.appProfile(),
      providerInstallationId: String(installation.id),
      providerAccountId: String(installation.account.id),
      providerAccountLogin: String(installation.account.login),
      providerAccountType: String(installation.account.type ?? "Unknown"),
      repositorySelection: installation.repository_selection === "all" ? "all" : "selected",
      permissions: Object.freeze({ ...(installation.permissions ?? {}) }),
      status,
      statusChangedAt: occurredAt,
      installedAt: installation.created_at ? new Date(installation.created_at) : now,
      suspendedAt: status === "suspended"
        ? new Date(installation.suspended_at ?? occurredAt)
        : null,
      deletedAt: status === "deleted" ? occurredAt : null,
      lastVerifiedAt: now,
    }));
  }

  private async applyRepositorySelectionEvent(
    payload: z.infer<typeof installationRepositoriesEventSchema>,
  ): Promise<void> {
    const installation = payload.installation;
    const existing = await this.installations.requireActive(this.runtime.appProfile(), String(installation.id));
    await this.installations.record(Object.freeze({
      ...existing,
      repositorySelection: installation.repository_selection === "all" ? "all" : "selected",
      permissions: Object.freeze({ ...(installation.permissions ?? existing.permissions) }),
      lastVerifiedAt: new Date(),
    }));
  }
}

function resolveInstallationStatus(action: string): "active" | "suspended" | "deleted" {
  if (action === "deleted") return "deleted";
  return action === "suspend" ? "suspended" : "active";
}
