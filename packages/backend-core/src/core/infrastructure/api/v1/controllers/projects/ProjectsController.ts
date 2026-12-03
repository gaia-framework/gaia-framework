import { inject, injectable } from 'inversify';
import type { Response } from 'express';
import type { ZodType } from 'zod';
import type { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';
import { ProjectAppService } from '../../../../../application/services/projects/ProjectAppService.js';
import { ProjectError } from '../../../../../domain/models/projects/Project.js';
import type { LoggerService } from '../../../../../domain/ports/services/LoggerService.js';
import CoreTypes from '../../../../di/types.js';
import {
  CreateProjectSchema,
  UpdateProjectSchema,
  MoveProjectConversationSchema,
  ProjectIdSchema,
} from '../../requests/projects/ProjectRequestSchemas.js';

@injectable()
export class ProjectsController {
  constructor(
    @inject(CoreTypes.ProjectAppService)
    private readonly projects: ProjectAppService,
    @inject(CoreTypes.LoggerService) private readonly logger: LoggerService,
  ) {}

  list = (req: AuthenticatedRequest, res: Response) =>
    this.handle(req, res, (userId) => this.projects.list(userId));

  get = (req: AuthenticatedRequest, res: Response) =>
    this.handle(req, res, (userId) => this.projects.get(this.id(req), userId));

  create = (req: AuthenticatedRequest, res: Response) =>
    this.handle(
      req,
      res,
      (userId) =>
        this.projects.create(userId, this.parse(CreateProjectSchema, req.body)),
      201,
    );

  update = (req: AuthenticatedRequest, res: Response) =>
    this.handle(req, res, (userId) =>
      this.projects.update(
        this.id(req),
        userId,
        this.parse(UpdateProjectSchema, req.body),
      ),
    );

  delete = (req: AuthenticatedRequest, res: Response) =>
    this.handle(
      req,
      res,
      (userId) => this.projects.delete(this.id(req), userId),
      204,
    );

  move = (req: AuthenticatedRequest, res: Response) =>
    this.handle(
      req,
      res,
      (userId) =>
        this.projects.move(
          this.id(req),
          userId,
          this.parse(MoveProjectConversationSchema, req.body).projectId,
        ),
      204,
    );

  private id(req: AuthenticatedRequest): string {
    return this.parse(ProjectIdSchema, req.params.id);
  }

  private parse<T>(schema: ZodType<T>, value: unknown): T {
    const result = schema.safeParse(value);
    if (!result.success) throw new InvalidProjectRequest();

    return result.data;
  }

  private async handle(
    req: AuthenticatedRequest,
    res: Response,
    operation: (userId: string) => Promise<unknown>,
    status = 200,
  ): Promise<void> {
    if (!req.userId) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    try {
      const result = await operation(req.userId);
      if (status === 204) res.status(204).end();
      else res.status(status).json(result);
    } catch (error) {
      if (error instanceof InvalidProjectRequest)
        res.status(400).json({ error: 'Invalid project request' });
      else if (error instanceof ProjectError)
        res.status(error.status).json({ error: error.message });
      else {
        this.logger.error('Project request failed', { error });
        res.status(500).json({ error: 'Projects are temporarily unavailable' });
      }
    }
  }
}

class InvalidProjectRequest extends Error {}
