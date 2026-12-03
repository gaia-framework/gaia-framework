import { constants, type Dir } from 'node:fs';
import { open, opendir, type FileHandle } from 'node:fs/promises';

interface FileResource { kind: 'file'; entered: boolean; opening?: Promise<FileHandle>; actual?: FileHandle;
  closing?: Promise<void>; closeEntered?: boolean; closed: boolean; noResourceFailure?: boolean }
interface DirectoryResource { kind: 'directory'; entered: boolean; opening?: Promise<Dir>; actual?: Dir;
  closing?: Promise<void>; closeEntered?: boolean; closed: boolean; noResourceFailure?: boolean }
type Resource = FileResource | DirectoryResource;

/** Local to this native filesystem owner. No fd/event/property substitutes for original close-promise SUCCESS. */
export class ProtectedFileCustody {
  private readonly resources: Resource[] = [];
  private readonly errors: unknown[] = [];
  private readonly keeper: ReturnType<typeof setInterval>;
  private cleanup?: Promise<void>;

  /** Internal owning-boundary seam; production always uses these exact native functions. */
  constructor(private readonly io: { open: typeof open; opendir: typeof opendir } = { open, opendir }) {
    this.keeper = setInterval((owner: object) => { void owner; }, 100, this);
    this.keeper.ref();
  }

  remember(error: unknown): void { if (!this.errors.includes(error)) this.errors.push(error); }

  async file(path: string, flags: number, mode?: number): Promise<FileHandle> {
    const resource: FileResource = { kind: 'file', entered: false, closed: false };
    this.resources.push(resource);
    resource.entered = true;
    resource.opening = this.io.open(path, flags, mode);
    try { resource.actual = await resource.opening; return resource.actual; }
    catch (error) {
      if (this.io.open === open && nativeNoResource(error, 'open', path, flags)) resource.noResourceFailure = true;
      this.remember(error); throw error;
    }
  }

  async cursor(path: string): Promise<Dir> {
    const resource: DirectoryResource = { kind: 'directory', entered: false, closed: false };
    this.resources.push(resource);
    resource.entered = true;
    resource.opening = this.io.opendir(path, { bufferSize: 32 });
    try { resource.actual = await resource.opening; return resource.actual; }
    catch (error) {
      if (this.io.opendir === opendir && nativeNoResource(error, 'opendir', path)) resource.noResourceFailure = true;
      this.remember(error); throw error;
    }
  }

  async closeOriginal(actual: FileHandle | Dir): Promise<void> {
    const resource = this.resources.find(value => value.actual === actual);
    requireCustody(resource && !resource.closed);
    if (!resource.closing) {
      requireCustody(!resource.closeEntered); resource.closeEntered = true;
      try { resource.closing = actual.close(); }
      catch (error) { this.remember(error); throw error; }
    }
    try { await resource.closing; resource.closed = true; }
    catch (error) { this.remember(error); throw error; }
  }

  get settled(): boolean {
    return this.resources.every(resource => !resource.entered || resource.closed || resource.noResourceFailure === true);
  }

  finish(): Promise<void> {
    this.cleanup ??= (async () => {
      // Initiate each actual close once, including when another object's close never settles.
      const closes: Promise<void>[] = [];
      for (const resource of [...this.resources].reverse()) {
        if (!resource.actual || resource.closed) continue;
        try {
          if (!resource.closing) {
            if (resource.closeEntered) continue;
            resource.closeEntered = true; resource.closing = resource.actual.close();
          }
          const completion = resource.closing.then(() => { resource.closed = true; }, error => { this.remember(error); });
          closes.push(completion);
        } catch (error) { this.remember(error); }
      }
      await Promise.all(closes);
      while (!this.settled) await pause();
      clearInterval(this.keeper);
      if (this.errors.length === 1) throw this.errors[0];
      if (this.errors.length) throw new AggregateError([...this.errors], 'Original protected filesystem operation failed');
    })();
    return this.cleanup;
  }
}

/** Only the rejected original fixed native request can establish that no descriptor was acquired. */
function nativeNoResource(error: unknown, syscall: 'open' | 'opendir', path: string, flags?: number): boolean {
  if (!(error instanceof Error) || !('code' in error) || !('syscall' in error) || !('path' in error)
    || !('errno' in error) || error.syscall !== syscall || error.path !== path
    || typeof error.errno !== 'number' || !Number.isSafeInteger(error.errno) || error.errno >= 0) return false;
  return error.code === 'ENOENT' || syscall === 'open' && error.code === 'EEXIST' && flags !== undefined
    && (flags & constants.O_CREAT) !== 0 && (flags & constants.O_EXCL) !== 0;
}

function pause(): Promise<void> { return new Promise(resolve => setTimeout(resolve, 100)); }

function requireCustody(value: unknown): asserts value { if (!value) throw new Error('Protected filesystem custody is unavailable'); }
