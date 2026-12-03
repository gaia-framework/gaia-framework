/** Only persist acceptance images whose decoder identified a supported format. */
export function acceptanceImageExtension(format: unknown): string {
    const extension = new Map([['png', 'png'], ['jpeg', 'jpg'], ['webp', 'webp'], ['gif', 'gif']])
        .get(typeof format === 'string' ? format : '');
    if (!extension)
        throw new Error('Acceptance image has an unsupported or missing decoded format');
    return extension;
}
