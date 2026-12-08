import express from 'express';
import type { GaiaWorkflowEffects } from '../execution/GaiaWorkflowEffects.js';
import { idempotencyKey, owner, translateWorkflowError } from './WorkflowHttp.js';
import { approvalDecision, parse } from './requests/WorkflowRequests.js';

export class ToolOperationsRouter {
  readonly router = express.Router();

  constructor(effects: GaiaWorkflowEffects) {
    this.router.get('/:id/approval', async (req, res) => {
      const approval = await effects.getApproval(owner(req), req.params.id);
      res.json({ approval });
    });
    this.router.post('/:id/approval/decisions', async (req, res) => {
      const request = parse(approvalDecision, req.body);
      const key = req.get('Idempotency-Key') ? idempotencyKey(req) : undefined;
      const approval = await effects.decideApproval(
        owner(req),
        req.params.id,
        request.decision,
        request.requestHash,
        key,
      );
      res.json({ approval });
    });
    this.router.use(translateWorkflowError);
  }
}
