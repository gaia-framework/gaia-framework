declare module "postject" {
    interface InjectOptions {
        sentinelFuse: string;
        machoSegmentName: string;
    }
    export function inject(filename: string, resourceName: string, resource: Buffer, options: InjectOptions): Promise<void>;
    const defaultExport: {
        inject: typeof inject;
    };
    export default defaultExport;
}
