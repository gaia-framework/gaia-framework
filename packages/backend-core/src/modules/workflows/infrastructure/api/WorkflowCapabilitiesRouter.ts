import express from 'express';
import { WorkflowCapabilityCatalog } from '../execution/WorkflowCapabilityCatalog.js';
import { owner, translateWorkflowError } from './WorkflowHttp.js';
import { catalogQuery, parse } from './requests/WorkflowRequests.js';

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
