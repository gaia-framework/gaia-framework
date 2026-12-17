import { z } from 'zod';
import { imageQualities, imageBackgrounds, imageOutputFormats } from '../../../../../domain/models/images/ImageOutputOptions.js';

export const imageOutputOptionsSchema = {
  quality: z.enum(imageQualities).optional(),
  background: z.enum(imageBackgrounds).optional(),
  outputFormat: z.enum(imageOutputFormats).optional(),
  outputCompression: z.number().int().min(0).max(100).optional(),
  frameCount: z.number().int().min(2).max(16).optional(),
  frameDurationMs: z.number().int().min(20).max(2000).optional(),
};

export const imageOutputCapabilitiesSchema = z.object({
  referenceTagPrefix: z.string().optional(),
  qualities: z.array(z.string()).optional(),
  backgrounds: z.array(z.string()).optional(),
  outputFormats: z.array(z.string()).optional(),
  outputCompression: z.boolean().optional(),
  animation: z
    .object({
      minFrameCount: z.number(),
      maxFrameCount: z.number(),
      minFrameDurationMs: z.number(),
      maxFrameDurationMs: z.number(),
    })
    .optional(),
  customSize: z
    .object({
      multiple: z.number(),
      pixelRounding: z.int().positive().optional(),
      maxEdge: z.number(),
      minPixels: z.number(),
      maxPixels: z.number(),
      maxAspectRatio: z.number(),
    })
    .optional(),
});
