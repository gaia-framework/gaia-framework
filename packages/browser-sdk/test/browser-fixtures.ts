/** No browser channel or network side effects; preserves the browser collaborator shape. */
export class NoopBroadcastChannel extends EventTarget implements BroadcastChannel {
    readonly name: string;
    onmessage: ((this: BroadcastChannel, event: MessageEvent) => unknown) | null = null;
    onmessageerror: ((this: BroadcastChannel, event: MessageEvent) => unknown) | null = null;

    constructor(name = 'fixture') {
        super();
        this.name = name;
    }

    postMessage(_message: unknown): void {
    }

    close(): void {
    }
}

export function requestUrl(input: Parameters<typeof fetch>[0]): URL {
    return new URL(input instanceof Request ? input.url : input);
}
