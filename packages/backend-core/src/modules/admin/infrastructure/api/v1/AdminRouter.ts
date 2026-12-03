import express, { Router } from "express";
import { inject, injectable } from "inversify";
import { AuthMiddleware } from "../../../../../core/infrastructure/api/v1/middleware/AuthMiddleware.js";
import CoreTypes from "../../../../../core/infrastructure/di/types.js";
import { SharedTypes } from "../../../../../shared/di/types.js";
import type { AuthorizationMiddleware } from "../../../../../shared/http/HttpMiddleware.js";
import AdminTypes from "../../di/types.js";
import { AdminController } from "./AdminController.js";

@injectable()
export class AdminRouter {
  public router: Router;

  constructor(
    @inject(CoreTypes.AuthMiddleware) private readonly authMiddleware: AuthMiddleware,
    @inject(SharedTypes.AdminAuthorizationMiddleware)
    private readonly adminAuthorization: AuthorizationMiddleware,
    @inject(AdminTypes.AdminController) private readonly adminController: AdminController
  ) {
    this.router = express.Router();
    this.initializeRoutes();
  }

  private initializeRoutes() {
    this.router.use((_req, res, next) => {
      res.set('Cache-Control', 'no-store');
      next();
    });
    this.router.use(this.authMiddleware.authenticate);
    this.router.use(this.adminAuthorization.authorize);

    this.router.get('/credential-verification', (req, res) => this.adminController.getCredentialVerification(req, res));
    this.router.get('/api-keys', (req, res) => this.adminController.listApiKeys(req, res));
    this.router.post(`/api-keys`, (req, res) => this.adminController.createApiKey(req, res));
    this.router.delete('/api-keys/:id', (req, res) => this.adminController.revokeApiKey(req, res));
    this.router.post('/bot-services', (req, res) => this.adminController.createBotService(req, res));
    this.router.get('/bot-services', (req, res) => this.adminController.listBotServices(req, res));
    this.router.post('/bot-services/:id/rotate', (req, res) => this.adminController.rotateBotServiceKey(req, res));
    this.router.delete('/bot-services/:id', (req, res) => this.adminController.deleteBotService(req, res));
    this.router.get('/operations/status', (req, res) => this.adminController.getOperationsStatus(req, res));

    this.router.get("/users", (req, res) => this.adminController.getUsers(req, res));
    this.router.get("/users/:id", (req, res) => this.adminController.getUser(req, res));
    this.router.post("/users", (req, res) => this.adminController.createUser(req, res));
    this.router.post("/external-user-lookups", (req, res) => this.adminController.lookupExternalUser(req, res));
    this.router.post("/external-user-resolutions", (req, res) => this.adminController.resolveExternalUser(req, res));

    this.router.delete("/users/:id", (req, res) => this.adminController.deleteUser(req, res));
    this.router.put("/users/:id", (req, res) => this.adminController.updateUserRole(req, res));
    this.router.get('/recovery/access-requests', (req, res) => this.adminController.listPendingAccountAccessRecoveryApprovals(req, res));
    this.router.post('/recovery/access-requests/:id/approve', (req, res) => this.adminController.approveAccountAccessRecoveryRequest(req, res));
    this.router.post('/recovery/access-requests/:id/reject', (req, res) => this.adminController.rejectAccountAccessRecoveryRequest(req, res));

    this.router.get("/allowed-users", (req, res) => this.adminController.getAllowedUsers(req, res));
    this.router.post("/allowed-users", (req, res) => this.adminController.addAllowedUser(req, res));
    this.router.delete("/allowed-users/:email", (req, res) => this.adminController.removeAllowedUser(req, res));
  }
}
