import express, { Router } from "express";
import { inject, injectable } from "inversify";
import { PromptsController } from "../../controllers/prompts/PromptsController.js";
import CoreTypes from "../../../../di/types.js";

@injectable()
export class PromptsRouter {
  public router: Router;

  constructor(
    @inject(CoreTypes.PromptsController) private readonly promptController: PromptsController,
  ) {
    this.router = express.Router();
    this.initializeRoutes();
  }

  private initializeRoutes() {
    this.router.get("/", (req, res) => this.promptController.getUserPrompts(req, res));
    this.router.post("/", (req, res) => this.promptController.createPrompt(req, res));
    this.router.get("/user", (req, res) => this.promptController.getUserPrompts(req, res));
    this.router.get("/:id", (req, res) => this.promptController.getPromptById(req, res));
    this.router.put("/:id", (req, res) => this.promptController.updatePrompt(req, res));
    this.router.delete("/:id", (req, res) => this.promptController.deletePrompt(req, res));
  }
}
