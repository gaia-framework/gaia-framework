import type { Request, Response } from 'express';
import { inject, injectable, optional } from 'inversify';
import { z } from 'zod';
import { SharedTypes } from '../../../../../shared/di/types.js';
import type { ComputerAppService } from '../../../../../shared/application/services/computers/ComputerAppService.js';
import { ComputerLifecycleError } from '../../../domain/errors/ComputerLifecycleError.js';
import { WorkspaceProfileError } from '../../../domain/errors/WorkspaceProfileError.js';
import { workspacePoolRecoveryReason } from '../../../domain/errors/WorkspacePoolRecoveryError.js';
import { poolWaitMessage } from '../../../domain/ports/repositories/DurableWorkspaceRepository.js';
import { MachineTypes } from '../../di/machineTypes.js';
import type { MachineCapacityRegistrationService } from '../../../application/services/machines/MachineCapacityRegistrationService.js';

import {
  computerIdentitySchema as identity, computerPageQuerySchema as page, computerCreateRequestSchema as creation, computerOperationRequestSchema as operation, computerCapacityApprovalRequestSchema as capacityApproval,
  computerInitialDispositionRequestSchema, computerInventoryQuerySchema, computerPreferenceRequestSchema
} from './requests/ComputerRequestSchemas.js';

@injectable()
export class ComputersController {
  constructor(@inject(SharedTypes.ComputerAppService) private readonly computers: ComputerAppService,
    @optional() @inject(MachineTypes.CapacityRegistrationService) private readonly capacity?: MachineCapacityRegistrationService) { }

  async list(req: Request, res: Response): Promise<void> {
    await this.respond(req, res, async userId => this.computers.list(userId, computerInventoryQuerySchema.parse(req.query)));
  }

  async preference(req: Request, res: Response): Promise<void> {
    await this.respond(req, res, async userId => {
      const input = computerPreferenceRequestSchema.parse(req.body);
      if (!this.computers.setPreference) throw new Error('Computer preferences are unavailable');
      await this.computers.setPreference(userId, input.computerId, input.conversationId);
      return input;
    });
  }

  async create(req: Request, res: Response): Promise<void> {
    await this.respond(req, res, async userId => this.computers.create(userId, creation.parse(req.body)), 201);
  }

  async inspect(req: Request, res: Response): Promise<void> {
    await this.respond(req, res, async userId => this.computers.inspect(userId, identity.parse(req.params.computerId)));
  }

  async workspaces(req: Request, res: Response): Promise<void> {
    await this.respond(req, res, async userId => {
      const result = await this.computers.listWorkspaces(userId, identity.parse(req.params.computerId), page.parse(req.query));
      // Management views contain no execution metadata, callback configuration or runner credentials.
      return {
        nextCursor: result.nextCursor, workspaces: result.workspaces.map(run => ({
          id: run.id, computerId: run.computerId, conversationId: run.conversationId,
          status: run.status, durable: run.durable, placement: run.placement,
          gui: run.gui,
          storageProvisioned: run.storageProvisioned,
          recoveryReason: run.placement?.provider === 'kubernetes' ? workspacePoolRecoveryReason(run.lastError) : undefined,
          ...(run.placement?.provider === 'kubernetes' && run.status === 'queued'
            && run.lastError === poolWaitMessage && { waitingForCapacitySince: run.lastActivityAt }),
          createdAt: run.createdAt, startedAt: run.startedAt, finishedAt: run.finishedAt,
        }))
      };
    });
  }

  async operate(req: Request, res: Response): Promise<void> {
    await this.respond(req, res, async userId => {
      const input = operation.parse(req.body);
      return this.computers.operate(userId, identity.parse(req.params.computerId), input.action, input.operationId);
    });
  }

  async approveCapacity(req: Request, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    await this.respond(req, res, async userId => {
      const computerId = identity.parse(req.params.computerId), input = capacityApproval.parse(req.body);
      await this.computers.inspect(userId, computerId);
      if (!this.capacity) throw new Error('Computer capacity is unavailable');
      return this.capacity.approveOwned(userId, computerId, input);
    });
  }

  async inspectCapacity(req: Request, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    await this.respond(req, res, async userId => {
      const computerId = identity.parse(req.params.computerId);
      await this.computers.inspect(userId, computerId);
      if (!this.capacity) throw new Error('Computer capacity is unavailable');
      return this.capacity.inspectOwned(userId, computerId);
    });
  }

  async approveInitialDisposition(req: Request, res: Response): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    await this.respond(req, res, async userId => {
      const computerId = identity.parse(req.params.computerId);
      await this.computers.inspect(userId, computerId);
      const input = computerInitialDispositionRequestSchema.parse(req.body);
      if (!this.capacity) throw new Error('Computer capacity is unavailable');
      return this.capacity.approveInitialDispositionOwned(userId, computerId, input);
    });
  }

  private async respond(req: Request, res: Response, action: (userId: string) => Promise<unknown>, status = 200): Promise<void> {
    const userId: unknown = (req as Request & { userId?: unknown }).userId;
    if (typeof userId !== 'string' || !userId) {
      res.status(401).json({ code: 'unauthorized' });
      return;
    }
    try {
      res.status(status).json(await action(userId));
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ code: 'computer_invalid_request' });
        return;
      }
      if (error instanceof WorkspaceProfileError) {
        res.status(409).json({ code: error.code });
        return;
      }
      if (error instanceof ComputerLifecycleError) {
        const code = error.code;
        let status = 409;
        if (code === 'computer_not_found') status = 404;
        else if (code === 'computer_invalid_request') status = 400;
        res.status(status).json({ code });
        return;
      }
      res.status(503).json({ code: 'computer_unavailable' });
    }
  }
}
