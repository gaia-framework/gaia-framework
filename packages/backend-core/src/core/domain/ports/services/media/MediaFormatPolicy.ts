import type { MediaType } from "../../../models/media/Media.js";

export interface ValidatedMediaFormat {
  readonly mimeType: string;
  readonly extension: string;
}

export interface MediaFormatPolicy {
  validate(
    type: MediaType,
    declaredMimeType: string,
    content: Buffer,
  ): Promise<ValidatedMediaFormat>;
}
