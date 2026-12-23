import { request as requestHttp } from "node:http";
import { request as requestHttps } from "node:https";
import type { LookupFunction } from "node:net";
import { inject, injectable, unmanaged } from "inversify";
import { resolveHostAddresses, resolvePublicAddress, type ResolvedAddress, type AddressResolver } from "../network/PublicAddress.js";
import { waitForSharedPromise } from "../../../../shared/runtime/waitForSharedPromise.js";
import type {
  RemoteMediaFetcher,
  RemoteMediaFetchOptions,
  RemoteMediaFetchResult,
} from "../../../domain/ports/services/media/RemoteMediaFetcher.js";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../di/types.js";

export { assertPublicAddress as assertPublicMediaAddress, type ResolvedAddress } from "../network/PublicAddress.js";
export type RemoteMediaAddressResolver = AddressResolver;

interface RemoteMediaResponse extends AsyncIterable<Uint8Array> {
  readonly statusCode?: number;
  readonly headers: import("node:http").IncomingHttpHeaders;
  resume(): void;
}

export type RemoteMediaRequestExecutor = (
  url: URL,
  address: ResolvedAddress,
  signal: AbortSignal,
) => Promise<RemoteMediaResponse>;

const MAX_REDIRECTS = 5;

@injectable()
export class SafeHttpRemoteMediaFetcher implements RemoteMediaFetcher {
  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @unmanaged() private readonly addressResolver: RemoteMediaAddressResolver = resolveHostAddresses,
    @unmanaged() private readonly requestExecutor: RemoteMediaRequestExecutor = executePinnedRequest,
  ) {}

  async fetch(url: string, options: RemoteMediaFetchOptions): Promise<RemoteMediaFetchResult> {
    options.abortSignal?.throwIfAborted();
    const abortController = new AbortController();
    const signal = options.abortSignal
      ? AbortSignal.any([options.abortSignal, abortController.signal])
      : abortController.signal;
    const timeout = setTimeout(() => abortController.abort(), options.timeoutMs);
    try {
      return await this.fetchWithRedirects(url, options, signal, 0);
    } catch (cause) {
      abortController.abort();
      options.abortSignal?.throwIfAborted();
      this.loggerService.warn("[RemoteMediaFetcher] Remote media could not be fetched", {
        category: "remote_media_unavailable",
      });
      throw new Error("Remote media could not be fetched", { cause });
    } finally {
      clearTimeout(timeout);
    }
  }

  private async fetchWithRedirects(
    rawUrl: string,
    options: RemoteMediaFetchOptions,
    signal: AbortSignal,
    redirectCount: number,
  ): Promise<RemoteMediaFetchResult> {
    const url = this.parseUrl(rawUrl);
    const address = await waitForSharedPromise(resolvePublicAddress(url.hostname, this.addressResolver), signal);
    signal.throwIfAborted();
    const response = await this.requestExecutor(url, address, signal);

    if (this.isRedirect(response.statusCode)) {
      response.resume();
      if (redirectCount >= MAX_REDIRECTS) throw new Error("Remote media redirected too many times");
      const location = response.headers.location;
      if (!location) throw new Error("Remote media redirect was missing a location");
      return this.fetchWithRedirects(new URL(location, url).toString(), options, signal, redirectCount + 1);
    }
    if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
      response.resume();
      throw Object.assign(new Error("Remote media request failed"), { status: response.statusCode });
    }

    const declaredLength = Number(response.headers["content-length"]);
    if (Number.isFinite(declaredLength)) this.assertSize(declaredLength, options.maximumBytes);
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    for await (const chunk of response) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buffer.length;
      this.assertSize(totalBytes, options.maximumBytes);
      chunks.push(buffer);
    }
    return {
      buffer: Buffer.concat(chunks, totalBytes),
      mimeType: this.normalizeMimeType(response.headers["content-type"], options.defaultMimeType),
    };
  }

  private parseUrl(rawUrl: string): URL {
    const url = new URL(rawUrl);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
      throw new Error("Remote media URL is not allowed");
    }
    return url;
  }

  private assertSize(size: number, maximumBytes: number): void {
    if (!Number.isSafeInteger(size) || size < 0 || size > maximumBytes) {
      throw new Error("Remote media exceeds the configured size limit");
    }
  }

  private normalizeMimeType(value: string | string[] | undefined, fallback: string): string {
    const header = Array.isArray(value) ? value[0] : value;
    return header?.split(";")[0]?.trim().toLowerCase() || fallback;
  }

  private isRedirect(statusCode: number | undefined): boolean {
    return statusCode === 301 || statusCode === 302 || statusCode === 303
      || statusCode === 307 || statusCode === 308;
  }
}

export function pinnedMediaLookup(address: ResolvedAddress): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all) callback(null, [address]);
    else callback(null, address.address, address.family);
  };
}

function executePinnedRequest(
  url: URL,
  address: ResolvedAddress,
  signal: AbortSignal,
): Promise<RemoteMediaResponse> {
  const request = url.protocol === "https:" ? requestHttps : requestHttp;
  return new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
    const outgoing = request(url, {
      signal,
      lookup: pinnedMediaLookup(address),
      headers: { accept: "image/*,audio/*,video/*,application/pdf,application/octet-stream;q=0.8" },
    }, resolve);
    outgoing.once("error", reject);
    outgoing.end();
  });
}
