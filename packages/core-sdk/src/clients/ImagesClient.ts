import { GenerateImageParams } from "../models/images/requests/ImagesRequests";
import { GenerateImageResponse } from "../models/images/responses/ImagesResponses";
import { Transport } from "../transport";
import { RequestOptions } from "../types";
import type { EditImageParams, EditImageResponse, ImageEditingCapabilities } from '../models/images/ImageEditing';

export class ImagesClient {
  constructor(private readonly transport: Transport) {}

  /** Use the source provider by default, select a layerizer or reopen a prepared document. Treat SVG as untrusted. */
  async createLayerDocument(sourceMediaId: string, options?: RequestOptions & {
    model?: string;
    prompt?: string;
    editableText?: boolean;
    layerDocumentId?: string;
  }): Promise<{ svg: string }> {
    const response = await this.transport.request('/images/layer-documents', {
      method: 'POST', signal: options?.signal, body: JSON.stringify({
        sourceMediaId, model: options?.model, prompt: options?.prompt,
        editableText: options?.editableText, layerDocumentId: options?.layerDocumentId,
      }),
      headers: { ...options?.headers, 'Content-Type': 'application/json' },
    }, options?.token);
    if (!response.ok) {
      const failure = await response.json().catch(() => ({})) as { error?: string };
      throw new Error(failure.error ?? 'Could not prepare editable layers.');
    }
    return response.json();
  }

  /** Upload an unlisted PNG selection for a saved source. White pixels mark the region to edit. */
  async uploadEditMask(maskSourceMediaId: string, dataUrl: string, options?: RequestOptions): Promise<{ mediaId: string }> {
    const response = await this.transport.request('/images/edits/masks', {
      method: 'POST', signal: options?.signal, body: JSON.stringify({ maskSourceMediaId, dataUrl }),
      headers: { ...options?.headers, 'Content-Type': 'application/json' },
    }, options?.token);
    if (!response.ok) {
      const failure = await response.json().catch(() => ({})) as { code?: string; error?: string };
      throw Object.assign(new Error(failure.error ?? 'Unable to upload the painted selection'), { code: failure.code, status: response.status });
    }
    return response.json();
  }

  /** Reuse the same idempotencyKey when retrying one logical edit; a different edit needs a new key. */
  async editImage(params: EditImageParams, options: RequestOptions & { idempotencyKey: string }): Promise<EditImageResponse> {
    if (!options.idempotencyKey?.trim()) throw new Error('Image editing requires an idempotency key');
    const response = await this.transport.request('/images/edits', {
      method: 'POST', signal: options.signal, body: JSON.stringify(params),
      headers: { ...(options.headers ?? {}), 'Content-Type': 'application/json', 'Idempotency-Key': options.idempotencyKey },
    }, options.token);
    if (!response.ok) {
      const failure = await response.json().catch(() => ({})) as { code?: string; error?: string };
      throw Object.assign(new Error(failure.error ?? 'Image editing failed'), { code: failure.code, status: response.status });
    }
    return response.json();
  }

  async getEditingCapabilities(options?: RequestOptions): Promise<ImageEditingCapabilities> {
    const response = await this.transport.request('/images/edits/capabilities', { method: 'GET', signal: options?.signal, headers: options?.headers }, options?.token);
    if (!response.ok) throw new Error(`Unable to load image editing capabilities (${response.status})`);
    return response.json();
  }

  async generateImage(params: GenerateImageParams, options?: RequestOptions): Promise<GenerateImageResponse> {
    const body = {
      operation: params.operation, sourceMediaId: params.sourceMediaId,
      prompt: params.prompt, model: params.model, numberOfImages: params.numberOfImages, size: params.size,
      quality: params.quality, background: params.background, outputFormat: params.outputFormat, outputCompression: params.outputCompression,
      frameCount: params.frameCount, frameDurationMs: params.frameDurationMs,
    };

    const response = await this.transport.request('/images', {
      method: 'POST',
      signal: options?.signal ?? params.signal,
      body: JSON.stringify(body),
      headers: {
        'Content-Type': 'application/json'
      }
    }, options?.token);

    if (!response.ok) {
      const failure = await response.json().catch(() => ({})) as { error?: string; code?: string };
      throw Object.assign(new Error(failure.error ?? `Failed to generate image: ${response.status} ${response.statusText}`),
        { status: response.status, code: failure.code });
    }

    return response.json();
  }
}
