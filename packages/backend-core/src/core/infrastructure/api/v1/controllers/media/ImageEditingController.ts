import { inject, injectable } from 'inversify';
import type { Response } from 'express';
import CoreTypes from '../../../../di/types.js';
import type { AuthenticatedRequest } from '../../../../../../shared/types/authTypes.js';
import type { ImageEditingAppService } from '../../../../../application/services/media/ImageEditingAppService.js';
import { ImageEditingError } from '../../../../../domain/models/images/ImageEditing.js';
import { ImageEditRequestSchema } from '../../requests/images/ImageEditRequestSchema.js';

@injectable()
export class ImageEditingController {
  constructor(@inject(CoreTypes.ImageEditingAppService) private readonly editing: ImageEditingAppService) {}

  capabilities(req: AuthenticatedRequest, res: Response) {
    if (!req.userId) { res.status(401).json({ code: 'unauthorized' }); return; }
    res.json(this.editing.getCapabilities());
  }

  async edit(req: AuthenticatedRequest, res: Response) {
    const controller = new AbortController();
    const closed = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', closed);
    try {
      if (!req.userId) throw new ImageEditingError('unauthorized', 'Authentication is required.', 401);
      const request = ImageEditRequestSchema.safeParse(req.body);
      if (!request.success) throw new ImageEditingError('image_edit_invalid_request', 'Invalid image editing request.', 400);
      const result = await this.editing.edit(req.userId, request.data,
        { idempotencyKey: req.get('Idempotency-Key') ?? '', abortSignal: controller.signal });
      res.json(result);
    } catch (error) {
      if (res.destroyed) return;
      if (error instanceof ImageEditingError) { res.status(error.statusCode).json({ code: error.code, error: error.message }); return; }
      res.status(502).json({ code: 'image_edit_failed', error: 'Image editing failed. No automatic provider retry was performed.' });
    } finally { res.off('close', closed); }
  }
}
