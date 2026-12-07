import express from 'express';
import { z } from 'zod';
import { WorkflowCapabilityCatalog } from '../execution/WorkflowCapabilityCatalog.js';
import { owner, translateWorkflowError } from './WorkflowHttp.js';
import { parse } from './requests/WorkflowRequests.js';

const catalogQuery = z.strictObject({
  conversationId: z.string().min(1).max(160).optional(),
  projectId: z.string().min(1).max(160).optional(),
  cursor: z.string().min(1).max(200).optional(),
  search: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(250).optional(),
});

export class WorkflowCapabilitiesRouter {
  readonly router = express.Router();

  constructor(catalog: WorkflowCapabilityCatalog) {
    this.router.get('/', async (req, res) => {
      const query = parse(catalogQuery, { ...req.query });
      res.json(await catalog.list(owner(req), query));
    });
    this.router.use(translateWorkflowError);
  }
}
