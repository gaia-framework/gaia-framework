import express from 'express';
import { inject, injectable, optional } from 'inversify';
import { HostedGuestEnrollmentController } from './HostedGuestEnrollmentController.js';
import { SharedTypes } from '../../../../../shared/di/types.js';
import type { AuthenticationMiddleware, AuthorizationMiddleware } from '../../../../../shared/http/HttpMiddleware.js';
import { MachineAdministrationController } from './MachineAdministrationController.js';

@injectable()
export class MachineAdministrationRouter {
  readonly router = express.Router();

  constructor(
    @inject(MachineAdministrationController) controller: MachineAdministrationController,
    @inject(SharedTypes.AuthMiddleware) authentication: AuthenticationMiddleware,
    @inject(SharedTypes.AdminAuthorizationMiddleware) authorization: AuthorizationMiddleware,
    @optional() @inject(HostedGuestEnrollmentController) hosted?: HostedGuestEnrollmentController,
  ) {
    this.router.use((_req, res, next) => {
      res.set('Cache-Control', 'no-store');
      next();
    });
    this.router.post('/azure/enrollment', (req, res, next) => hosted ? hosted.issue(req, res, 'enroll') : next('router'));
    this.router.post('/azure/initialize-data', (req, res, next) => hosted ? hosted.issue(req, res, 'initialize') : next('router'));
    this.router.use(authentication.authenticate);
    this.router.use(authorization.authorize);
    this.router.post('/enrollments', (req, res) => controller.enroll(req, res));
    this.router.post('/:machineId/revocation', (req, res) => controller.revoke(req, res));
  }
}
