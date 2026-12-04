import type { ImageEditLimits, ImageEditModelInfo, ImageEditRequest, ImageEditResult, ImageEditSelection } from '../../../domain/models/images/ImageEditing.js';
import type { Media } from '../../../domain/models/media/Media.js';
import type { ImageEditBytes } from '../../../domain/ports/ai/images/ImageEditingProvider.js';

export interface ImageEditScope {
  conversationId: string;
  runId: string;
  messageIds: readonly string[];
}

export interface ImageEditInputService {
  authorize(userId: string, ids: string[], scope?: ImageEditScope): Promise<Media[]>;
  read(media: Media[], limits: ImageEditLimits, signal: AbortSignal): Promise<ImageEditBytes[]>;
  prepareMask(source: Media, dataUrl: string, limits: ImageEditLimits, signal: AbortSignal): Promise<Buffer>;
}

export interface ImageEditingAppService {
  getCapabilities(): { enabled: boolean; defaultModel: string; models: ImageEditModelInfo[]; limits: ImageEditLimits };
  uploadMask(userId: string, sourceId: string, dataUrl: string, signal: AbortSignal): Promise<{ mediaId: string }>;
  validateMaskSelection(userId: string, selection: ImageEditSelection): Promise<void>;
  edit(userId: string, request: ImageEditRequest, execution: {
    idempotencyKey: string;
    scope?: ImageEditScope;
    authorizeDispatch?: () => Promise<void>;
    abortSignal?: AbortSignal;
  }): Promise<ImageEditResult>;
}
