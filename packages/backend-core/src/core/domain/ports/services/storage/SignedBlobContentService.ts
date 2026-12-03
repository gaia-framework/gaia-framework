import type { Readable } from "node:stream";

export interface SignedBlobContentResult {
  readonly stream: Readable;
  readonly contentType: string;
  readonly contentDisposition: string;
  readonly downloadContentDisposition: string;
  readonly contentLength: number;
  readonly totalLength: number;
  readonly etag: string;
  readonly lastModified: Date;
  readonly range?: {
    readonly start: number;
    readonly end: number;
  };
}

export class InvalidBlobDeliveryTokenError extends Error {
  constructor() {
    super("The media delivery token is invalid or expired");
    this.name = "InvalidBlobDeliveryTokenError";
  }
}

export class BlobContentNotFoundError extends Error {
  constructor() {
    super("The requested media content was not found");
    this.name = "BlobContentNotFoundError";
  }
}

export class BlobRangeNotSatisfiableError extends Error {
  constructor(readonly totalLength: number) {
    super("The requested media range is not satisfiable");
    this.name = "BlobRangeNotSatisfiableError";
  }
}

export interface SignedBlobContentService {
  createSignedContentUrl(mediaId: string): Promise<{ url: string; expiresAt: Date }>;
  openSignedContent(token: string, rangeHeader?: string): Promise<SignedBlobContentResult>;
}
