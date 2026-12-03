import { inject, injectable } from "inversify";
import { Router } from "express";
import { MediaContentController } from "../../../controllers/media/MediaContentController.js";
import CoreTypes from "../../../../../di/types.js";

@injectable()
export class MediaContentRouter {
  readonly router = Router();

  constructor(
    @inject(CoreTypes.MediaContentController)
    private readonly controller: MediaContentController,
  ) {
    this.router.get("/:token", (req, res) => this.controller.getContent(req, res));
    this.router.head("/:token", (req, res) => this.controller.getContent(req, res));
  }
}
