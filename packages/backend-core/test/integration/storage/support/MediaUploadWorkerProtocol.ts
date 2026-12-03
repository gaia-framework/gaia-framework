/** stdout transport chunks do not imply complete newline-delimited worker records. */
export function completedWorkerOutput(buffer: string, prefix: string): string | undefined {
    const newline = buffer.lastIndexOf('\n');
    if (newline < 0)
        return undefined;
    const line = buffer.slice(0, newline + 1).split(/\r?\n/).find(item => item.startsWith(prefix));
    return line?.slice(prefix.length);
}
