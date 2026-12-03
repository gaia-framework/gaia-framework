import { z } from "zod";

export const ContentItemSchema = z.union([
  z.object({
    type: z.enum(['text', 'reasoning_text', 'intermediate_text']),
    contentItemId: z.string().optional(),
    text: z.string(),
  }),
  z.object({
    type: z.literal('image'),
    contentItemId: z.string().optional(),
    url: z.string().optional(),
    mediaId: z.string().uuid().optional(),
  }).refine(value => Boolean(value.url) !== Boolean(value.mediaId), {
    message: 'Image content requires exactly one of url or mediaId',
  }),
  z.object({
    type: z.literal('audio'),
    contentItemId: z.string().optional(),
    url: z.string().optional(),
    mediaId: z.string().uuid().optional(),
  }).refine(value => Boolean(value.url) !== Boolean(value.mediaId), {
    message: 'Audio content requires exactly one of url or mediaId',
  }),
  z.object({
    type: z.literal('video'),
    contentItemId: z.string().optional(),
    url: z.string().optional(),
    mediaId: z.string().uuid().optional(),
  }).refine(value => Boolean(value.url) !== Boolean(value.mediaId), {
    message: 'Video content requires exactly one of url or mediaId',
  }),
  z.object({
    type: z.literal('document'),
    contentItemId: z.string().optional(),
    url: z.string().optional(),
    mediaId: z.string().uuid().optional(),
  }).refine(value => Boolean(value.url) !== Boolean(value.mediaId), {
    message: 'Document content requires exactly one of url or mediaId',
  }),
]);
