import type { ImageContentItem, ContentItem } from '../../models/messages/Message.js';

export function isImageEditingToolName(name: string): boolean {
  return name === 'imageEditing' || name === 'edit_image' || name === 'layerize_image';
}

/** Canonical image references only: never infer a source from a URL or arbitrary string. */
export function collectImageReferences(value: unknown): ImageContentItem[] {
  const result = new Map<string, ImageContentItem>();
  const visit = (node: unknown, depth: number) => {
    if (!node || typeof node !== 'object' || depth > 12 || result.size >= 32) return;
    if (Array.isArray(node)) { node.slice(0, 1000).forEach(item => visit(item, depth + 1)); return; }
    const record = node as Record<string, unknown>;
    if (record.type === 'image' && typeof record.mediaId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(record.mediaId)) {
      result.set(record.mediaId, { type: 'image', mediaId: record.mediaId });
      return;
    }
    if (record.type === 'tool_invocation') {
      if (record.status === 'completed') visit(record.displayResult, depth + 1);
      return;
    }
    Object.values(record).slice(0, 100).forEach(item => visit(item, depth + 1));
  };
  visit(value, 0);
  return [...result.values()];
}

export function imageEditContextContent(content: ContentItem[]): ContentItem[] {
  const images = collectImageReferences(content);
  const ordinary = content.filter(item => !['reasoning_text', 'intermediate_text', 'tool_invocation'].includes(item.type));
  const existing = new Set(ordinary.filter(item => item.type === 'image').map(item => item.mediaId));
  const labels = new Set(ordinary.flatMap(item => item.type === 'text' ? [item.text] : []));
  const missing = images.map(image => `[GAIA image reference: ${image.mediaId}]`).filter(label => !labels.has(label));
  return [...ordinary, ...images.filter(image => !existing.has(image.mediaId)),
    ...missing.map(text => ({ type: 'text' as const, text }))];
}
