import express from 'express';
import { inject, injectable } from 'inversify';
import { WorkspaceTypes } from '../di/types.js';
import { WorkspacesController } from './WorkspacesController.js';
import { WorkspaceLifecycleController } from './WorkspaceLifecycleController.js';
import { SharedTypes } from '../../../../shared/di/types.js';
import type { HumanSessionAuthenticationMiddleware } from '../../../../shared/http/HttpMiddleware.js';
import { WorkspaceGuiController } from './desktop/WorkspaceGuiController.js';

@injectable()
export class WorkspacesRouter {
  public router = express.Router();

  constructor(
    @inject(WorkspaceTypes.WorkspacesController) private readonly workspacesController: WorkspacesController,
    @inject(WorkspaceTypes.WorkspaceLifecycleController) private readonly lifecycle: WorkspaceLifecycleController,
    @inject(SharedTypes.AuthMiddleware) private readonly auth: HumanSessionAuthenticationMiddleware,
    @inject(WorkspaceGuiController) private readonly gui: WorkspaceGuiController,
  ) {
    this.initializeRoutes();
  }

  initializeRoutes() {
    this.router.get('/runs/:runId/gui/control', this.auth.authenticateHumanSession, (req, res) => this.gui.inspect(req, res));
    this.router.post('/runs/:runId/gui/performance', this.auth.authenticateHumanSession, (req, res) => this.gui.performance(req, res));
    this.router.post('/runs/:runId/gui/control', this.auth.authenticateHumanSession, (req, res) => this.gui.control(req, res));
    this.router.post('/runs/:runId/gui/input', this.auth.authenticateHumanSession, (req, res) => this.gui.input(req, res));
    this.router.post('/runs/:runId/gui/input/drag', this.auth.authenticateHumanSession, (req, res) => this.gui.dragSample(req, res));
    this.router.post('/runs/:runId/gui/input/result', this.auth.authenticateHumanSession, (req, res) => this.gui.result(req, res));
    this.router.post('/runs/:runId/gui/video', this.auth.authenticateHumanSession, (req, res) => this.gui.video(req, res));
    this.router.post('/runs/:runId/gui/screenshot', this.auth.authenticateHumanSession, (req, res) => this.gui.screenshot(req, res));
    this.router.post('/runs/:runId/artifacts', (req, res) => this.workspacesController.publishArtifact(req, res));
    this.router.post("/github/isolated-clone", (req, res) => this.workspacesController.authorizeIsolatedClone(req, res));
    this.router.post('/github/isolated-remote', (req,res) => this.workspacesController.authorizeIsolatedRemote(req,res));
    this.router.post("/github/token", (req, res) => this.workspacesController.mintGithubToken(req, res));
    this.router.post("/github/commit-policy", (req, res) => this.workspacesController.resolveGithubCommitPolicy(req, res));
    this.router.post('/runs/:runId/credentials/renew', (req, res) => this.lifecycle.renew(req, res));
    this.router.get('/runs', this.auth.authenticate, (req, res) => this.lifecycle.list(req, res));
    this.router.get('/runs/:runId', this.auth.authenticate, (req, res) => this.lifecycle.inspect(req, res));
    this.router.delete('/runs/:runId', this.auth.authenticate, (req, res) => this.lifecycle.delete(req, res));
  }
}
