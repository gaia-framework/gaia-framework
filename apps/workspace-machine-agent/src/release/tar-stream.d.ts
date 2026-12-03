/** Narrow local declaration for the exact tar-stream 2.2.0 API used by this owner.
 * No @types/tar-stream dependency is installed or implied by the source candidate.
 * Runtime compatibility and this declaration require normal project qualification later.
 */
declare module 'tar-stream' {
  import { Readable, Writable } from 'node:stream';
  export interface Headers {
    name: string;
    type?: 'file' | 'directory' | 'symlink';
    mode?: number;
    size?: number;
    linkname?: string | null;
    uid?: number;
    gid?: number;
    mtime?: Date;
    uname?: string;
    gname?: string;
    devmajor?: number;
    devminor?: number;
  }
  export interface Pack extends Readable {
    entry(header: Headers, callback?: (error?: Error | null) => void): Writable | undefined;
    entry(header: Headers, bytes: Buffer, callback?: (error?: Error | null) => void): Writable | undefined;
    finalize(): void;
  }
  export function pack(): Pack;
  export function extract(): Writable;
}
