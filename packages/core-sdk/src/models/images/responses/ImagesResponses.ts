import type { MediaDto } from "../../media/Media";

export interface GenerateImageResponse {
  images: string[];
  media: MediaDto[];
}
