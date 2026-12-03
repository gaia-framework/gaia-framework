import type { ImageEditResult } from '../../../models/images/ImageEditing.js';

export interface ImageEditOperation {
  id: string;
  userId: string;
  fingerprint: string;
  status: 'processing' | 'completed' | 'failed' | 'unknown';
  result?: ImageEditResult;
}

export interface ImageEditOperationRepository {
  find(id: string, userId: string): Promise<ImageEditOperation | undefined>;
  claim(input: { id: string; userId: string; fingerprint: string; sourceIds: string[]; expiresAt: number }): Promise<{ claimed: boolean; operation: ImageEditOperation }>;
  complete(id: string, userId: string, result: ImageEditResult): Promise<boolean>;
  fail(id: string, userId: string, status: 'failed' | 'unknown'): Promise<void>;
  recoverExpired(): Promise<void>;
}
