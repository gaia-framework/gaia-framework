import type { Response } from 'express';
import { inject, injectable } from 'inversify';
import type { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';
import { AppError } from '../../../../../../shared/types/errorTypes.js';
import { InteractiveStateAppService } from '../../../../../application/services/messages/InteractiveStateAppService.js';
import { InteractiveStateParams, InteractiveStateUpdateSchema } from '../../requests/messages/InteractiveStateSchema.js';

@injectable()
export class InteractiveStateController {
  constructor(@inject(InteractiveStateAppService) private readonly service: InteractiveStateAppService) {}

  async handle(req: AuthenticatedRequest, res: Response): Promise<void> {
    res.set('Cache-Control', 'private, no-store');
    if (!req.userId) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const params = InteractiveStateParams.safeParse(req.params);
    if (!params.success) {
      res.status(400).json({ error: 'Invalid interactive answer identifiers.' });
      return;
    }

    let update;
    if (req.method === 'PUT') {
      const values = req.body?.values;
      if (!values || typeof values !== 'object' || Array.isArray(values)
        || Object.keys(values).length > 48 || Object.hasOwn(values, '__proto__')) {
        res.status(400).json({ error: 'Invalid interactive answer selections.' });
        return;
      }

      const parsed = InteractiveStateUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid interactive answer state.' });
        return;
      }
      update = parsed.data;
    }

    try {
      const state = await this.service.resolve({ userId: req.userId, ...params.data }, update);
      res.json(state);
    } catch (error) {
      if (error instanceof AppError) {
        res.status(error.statusCode).json(error.toJSON());
        return;
      }
      res.status(500).json({ error: 'Could not access interactive answer state.' });
    }
  }
}
