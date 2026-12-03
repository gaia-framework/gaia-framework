import { CodeReviewApplicationTypes } from "../../application/di/types.js";

export const CodeReviewTypes = {
  ...CodeReviewApplicationTypes,
  GitHubActionsOidcMiddleware: Symbol.for("GitHubActionsOidcMiddleware"),
  CodeReviewController: Symbol.for("CodeReviewController"),
  CodeReviewRouter: Symbol.for("CodeReviewRouter"),
  CodeReviewWebhookController: Symbol.for("CodeReviewWebhookController"),
  CodeReviewWebhookRouter: Symbol.for("CodeReviewWebhookRouter"),
} as const;
