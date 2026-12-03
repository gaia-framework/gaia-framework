import { pipeline } from "node:stream/promises";
import { inject, injectable } from "inversify";
import type { Request, Response } from "express";
import {
  BlobContentNotFoundError,
  BlobRangeNotSatisfiableError,
  InvalidBlobDeliveryTokenError,
  type SignedBlobContentService,
} from "../../../../../domain/ports/services/storage/SignedBlobContentService.js";
import CoreTypes from "../../../../di/types.js";

@injectable()
export class MediaContentController {
  constructor(
    @inject(CoreTypes.SignedBlobContentService)
    private readonly signedBlobContentService: SignedBlobContentService,
  ) {}

  async getContent(req: Request, res: Response): Promise<void> {
    try {
      const token = String(req.params.token ?? "");
      const content = await this.signedBlobContentService.openSignedContent(
        token,
        req.headers.range,
      );
      res.setHeader("Accept-Ranges", "bytes");
      // The validated, expiring delivery capability permits media-element embedding
      // from a separately hosted GAIA client. Other API responses retain their CORP policy.
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      res.setHeader("Cache-Control", "private, max-age=0, must-revalidate");
      res.setHeader("Content-Type", content.contentType);
      res.setHeader(
        "Content-Disposition",
        req.query.download === "1" ? content.downloadContentDisposition : content.contentDisposition,
      );
      res.setHeader("Content-Length", String(content.contentLength));
      res.setHeader("ETag", content.etag);
      res.setHeader("Last-Modified", content.lastModified.toUTCString());

      if (content.range) {
        res.status(206);
        res.setHeader(
          "Content-Range",
          `bytes ${content.range.start}-${content.range.end}/${content.totalLength}`,
        );
      }
      if (req.method === "HEAD") {
        content.stream.destroy();
        res.end();

        return;
      }

      await pipeline(content.stream, res);
    } catch (error) {
      if (res.headersSent) {
        res.destroy();

        return;
      }
      if (error instanceof InvalidBlobDeliveryTokenError) {
        res.status(403).json({ error: "Media delivery token is invalid or expired" });

        return;
      }
      if (error instanceof BlobContentNotFoundError) {
        res.status(404).json({ error: "Media content was not found" });

        return;
      }
      if (error instanceof BlobRangeNotSatisfiableError) {
        res.setHeader("Content-Range", `bytes */${error.totalLength}`);
        res.status(416).json({ error: "Requested media range is not satisfiable" });

        return;
      }

      res.status(503).json({ error: "Media content is temporarily unavailable" });
    }
  }
}
