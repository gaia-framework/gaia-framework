import express, { Router } from "express";
import { inject, injectable } from "inversify";
import { MemoriesController } from "../../controllers/memory/MemoriesController.js";
import CoreTypes from "../../../../di/types.js";

@injectable()
export class MemoriesRouter {
  public router: Router;
  
  constructor(
    @inject(CoreTypes.MemoriesController) private readonly memoriesController: MemoriesController,
  ) {
    this.router = express.Router();
    this.initializeRoutes();
  }

  private initializeRoutes() {
    this.router.get('/', async (req, res) => this.memoriesController.getMemories(req, res));
    this.router.post('/', async (req, res) => this.memoriesController.createMemory(req, res));
    this.router.put('/:memoryId/project', async (req, res) => this.memoriesController.moveMemory(req, res));
    this.router.patch('/:memoryId', async (req, res) => this.memoriesController.updateMemory(req, res));
    this.router.delete('/:memoryId', async (req, res) => this.memoriesController.deleteMemory(req, res));
    this.router.delete('/', async (req, res) => this.memoriesController.clearMemories(req, res));
  }
}
