import express from 'express';
import type { Workflow } from '../../domain/Workflow.js';
import { WorkflowService } from '../../application/WorkflowService.js';
import type { WorkflowBindingService } from '../triggers/WorkflowBindingService.js';
import * as requests from './requests/WorkflowRequests.js';
import { exportWorkflowTemplate, importWorkflowTemplate } from '../../domain/WorkflowTemplate.js';
import { expectedResource, expectedRevision, idempotencyKey, integer, owner, translateWorkflowError } from './WorkflowHttp.js';

function resourceTag(workflow: Workflow): string {
  return '"' + workflow.revision + '-' + (workflow.publishedVersion ?? 0) + '"';
}

export class WorkflowsRouter {
  readonly router = express.Router();

  constructor(
    private readonly workflows: WorkflowService,
    private readonly bindings: WorkflowBindingService,
  ) {
    this.definitions();
    this.publication();
    this.templates();
    this.triggers();
    this.executions();
    this.router.use(translateWorkflowError);
  }

  private definitions(): void {
    this.router.get('/', async (req, res) => {
      const page = await this.workflows.listPage(owner(req), requests.parse(requests.workflowsQuery, req.query));
      res.json({ workflows: page.items, nextCursor: page.nextCursor });
    });
    this.router.post('/', async (req, res) => {
      const input = requests.parse(requests.create, req.body);
      const workflow = await this.workflows.create(owner(req), input);
      res
        .location(req.baseUrl + '/' + workflow.id)
        .status(201)
        .json({ workflow });
    });
    this.router.get('/:id', async (req, res) => {
      const workflow = await this.workflows.get(owner(req), req.params.id);
      res.set({ ETag: resourceTag(workflow), 'Cache-Control': 'private, no-cache' }).json({ workflow });
    });
    this.router.patch('/:id', async (req, res) => {
      const changes = requests.parse(requests.edit, req.body);
      const { revision, publishedVersion } = expectedResource(req);
      const workflow = await this.workflows.update(owner(req), req.params.id, revision, changes, publishedVersion);
      res.set('ETag', resourceTag(workflow)).json({ workflow });
    });
    this.router.get('/:id/draft', async (req, res) => {
      const workflow = await this.workflows.get(owner(req), req.params.id);
      res
        .set('ETag', '"' + workflow.revision + '"')
        .json({ draft: workflow.draft, resourceBindings: workflow.resourceBindings, revision: workflow.revision });
    });
    this.router.put('/:id/draft', async (req, res) => {
      const update = requests.parse(requests.draftUpdate, req.body);
      const workflow =
        'definition' in update
          ? await this.workflows.saveDraft(
              owner(req),
              req.params.id,
              expectedRevision(req),
              update.definition,
              update.resourceBindings,
            )
          : await this.workflows.saveDraft(owner(req), req.params.id, expectedRevision(req), update);
      res.set('ETag', '"' + workflow.revision + '"').json({ workflow });
    });
  }

  private publication(): void {
    this.router.post('/:id/validations', async (req, res) => {
      const { draft, resourceBindings } = requests.parse(requests.validation, req.body);
      res.json(await this.workflows.validateDraft(owner(req), req.params.id, draft, resourceBindings));
    });
    this.router.post('/:id/versions', async (req, res) => {
      const { revision } = requests.parse(requests.publish, req.body);
      const version = await this.workflows.publish(owner(req), req.params.id, revision, idempotencyKey(req));
      res
        .location(req.baseUrl + '/' + req.params.id + '/versions/' + version.version)
        .status(201)
        .json({ version });
    });
    this.router.get('/:id/versions', async (req, res) => {
      res.json({ versions: await this.workflows.versions(owner(req), req.params.id) });
    });
    this.router.get('/:id/versions/:version', async (req, res) => {
      const version = await this.workflows.version(owner(req), req.params.id, integer(req.params.version, 1));
      res.json({ version });
    });
  }

  private templates(): void {
    this.router.get('/:id/template', async (req, res) => {
      const actor = owner(req);
      const item = await this.workflows.get(actor, req.params.id);
      const definition =
        req.query.version === undefined
          ? item.draft
          : (await this.workflows.version(actor, item.id, integer(req.query.version, 1))).definition;
      res.json({ template: exportWorkflowTemplate(item.name, definition) });
    });
    this.router.post('/imports', async (req, res) => {
      const actor = owner(req);
      const input = requests.parse(requests.templateImport, req.body, 512 * 1024);
      const draft = importWorkflowTemplate(input.template, input.bindings);
      requests.parse(requests.graph, draft);
      const workflow = await this.workflows.create(actor, {
        name: input.name ?? input.template.name,
        draft,
        projectId: input.projectId,
      });
      res
        .location(req.baseUrl + '/' + workflow.id)
        .status(201)
        .json({ workflow });
    });
  }

  private triggers(): void {
    this.router.post('/:id/bindings/:bindingId/deliveries', async (req, res) => {
      const payload = requests.parse(requests.openObject, req.body);
      const execution = await this.bindings.ingest(
        owner(req),
        req.params.id,
        req.params.bindingId,
        idempotencyKey(req),
        payload,
      );
      res.status(202).json({ execution });
    });
    this.router.get('/:id/bindings', async (req, res) => {
      res.json({ bindings: await this.bindings.list(owner(req), req.params.id) });
    });
    this.router.post('/:id/bindings', async (req, res) => {
      const input = requests.parse(requests.bindingInput, req.body);
      const key = req.get('Idempotency-Key') === undefined ? undefined : idempotencyKey(req);
      const binding = await this.bindings.create(owner(req), req.params.id, input, key);
      res.status(201).json({ binding });
    });
    this.router.get('/:id/bindings/:bindingId', async (req, res) => {
      res.json({ binding: await this.bindings.get(owner(req), req.params.id, req.params.bindingId) });
    });
    this.router.patch('/:id/bindings/:bindingId', async (req, res) => {
      const { status } = requests.parse(requests.bindingChange, req.body);
      const binding = await this.bindings.setState(owner(req), req.params.id, req.params.bindingId, status);
      res.json({ binding });
    });
    this.router.delete('/:id/bindings/:bindingId', async (req, res) => {
      await this.bindings.setState(owner(req), req.params.id, req.params.bindingId, 'retired');
      res.sendStatus(204);
    });
  }

  private executions(): void {
    this.router.post('/:id/executions', async (req, res) => {
      const input = requests.parse(requests.start, req.body);
      const execution = await this.workflows.start(owner(req), req.params.id, input, idempotencyKey(req));
      const location = req.baseUrl.replace(/\/workflows$/, '/workflow-executions/') + execution.id;
      res.location(location).status(202).json({ execution });
    });
    this.router.get('/:id/executions', async (req, res) => {
      const query = requests.parse(requests.executionsQuery, req.query);
      const page = await this.workflows.executionPage(owner(req), { ...query, workflowId: req.params.id });
      res.json({ executions: page.items, nextCursor: page.nextCursor });
    });
  }
}
