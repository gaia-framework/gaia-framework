import { Router } from "express";
import bodyParser from "body-parser";
import { inject, injectable } from "inversify";
import { CodeReviewTypes } from "../di/types.js";
import { CodeReviewWebhookController } from "./CodeReviewWebhookController.js";

@injectable()
export class CodeReviewWebhookRouter {
  readonly router = Router();

  constructor(
    @inject(CodeReviewTypes.CodeReviewWebhookController)
    controller: CodeReviewWebhookController,
  ) {
    this.router.post(
      "/github",
      bodyParser.raw({ type: "application/json", limit: "2mb" }),
      controller.handle,
    );
  }
}

