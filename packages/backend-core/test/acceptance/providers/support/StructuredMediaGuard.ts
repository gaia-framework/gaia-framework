const MEDIA_TYPES = new Set(['image', 'audio', 'video', 'document']);

function isInlineUrl(value: unknown): boolean {
    if (typeof value !== 'string')
        return false;
    const normalized = value.toLowerCase();
    return normalized.startsWith('data:') || normalized.includes(';base64,');
}

function isInlineMediaNode(value: object): boolean {
    if (!('type' in value) || typeof value.type !== 'string')
        return false;
    if (value.type.startsWith('blob_'))
        return true;
    if (value.type === 'input_image')
        return isInlineUrl('image_url' in value ? value.image_url : undefined);
    if (!MEDIA_TYPES.has(value.type))
        return false;
    return isInlineUrl('url' in value ? value.url : undefined) || Object.hasOwn(value, 'bucket') || Object.hasOwn(value, 'key');
}

export function containsInlineStructuredMedia(value: unknown): boolean {
    const pending: unknown[] = [value];
    while (pending.length > 0) {
        const current = pending.pop();
        if (Array.isArray(current)) {
            pending.push(...current);
            continue;
        }
        if (!current || typeof current !== 'object')
            continue;
        if (isInlineMediaNode(current))
            return true;
        pending.push(...Object.values(current));
    }
    return false;
}
