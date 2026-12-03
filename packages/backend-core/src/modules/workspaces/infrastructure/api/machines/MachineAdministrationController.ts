import type { Request, Response } from 'express';
import { inject, injectable } from 'inversify';
import { z } from 'zod';
import { MachineAuthenticationService } from '../../../application/services/machines/MachineAuthenticationService.js';
import { MachineAuthenticationError } from '../../../domain/errors/MachineAuthenticationError.js';
import { MachineTypes } from '../../di/machineTypes.js';

import { machineEnrollmentRequestSchema as enrollment, machineIdentitySchema as identity } from './requests/MachineAdministrationRequestSchemas.js';

/** Operator-only management; never mounted on the owner-scoped Computer router. */
@injectable()
export class MachineAdministrationController {
  constructor(@inject(MachineTypes.AuthenticationService) private readonly machines: MachineAuthenticationService) { }

  async enroll(req: Request, res: Response): Promise<void> {
    await this.respond(req, res, async operatorId => {
      const input = enrollment.parse(req.body);
      return this.machines.createEnrollment(operatorId, input.userId, input.computerId);
    }, 201);
  }

  async revoke(req: Request, res: Response): Promise<void> {
    await this.respond(req, res, async operatorId => {
      await this.machines.revoke(identity.parse(req.params.machineId), operatorId);
      // Revocation is an authority transition, not proof that the previous disk writer stopped.
      return { status: 'revoked', writerFenced: false };
    });
  }

  private async respond(req: Request, res: Response, action: (operatorId: string) => Promise<unknown>, status = 200): Promise<void> {
    res.set('Cache-Control', 'no-store');
    const request = req as Request & { userId?: unknown; user?: { role?: unknown } };
    if (typeof request.userId !== 'string' || !request.userId) {
      res.status(401).json({ code: 'unauthorized' });
      return;
    }
    if (request.user?.role !== 'admin' && request.user?.role !== 'owner') {
      res.status(403).json({ code: 'forbidden' });
      return;
    }
    try { res.status(status).json(await action(request.userId)); }
    catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ code: 'machine_invalid_request' });
        return;
      }
      if (error instanceof MachineAuthenticationError) {
        res.status(409).json({ code: 'machine_authority_rejected' });
        return;
      }
      res.status(503).json({ code: 'machine_authority_unavailable' });
    }
  }
}
