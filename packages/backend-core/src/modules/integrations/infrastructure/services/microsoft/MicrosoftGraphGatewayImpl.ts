import { injectable } from "inversify";
import { request as httpsRequest } from "node:https";
import { lookup } from "node:dns";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import type { MicrosoftGraphGateway } from "../../../application/ports/providers/MicrosoftGraphGateway.js";
import { AppError } from "../../../../../shared/types/errorTypes.js";
import { ExternalProviderRejection } from "../../../../../shared/integrations/ExternalProviderRejection.js";
import { withPrivateResourceTelemetry } from "../../../../../shared/utils/diagnostics/PrivateResourceTelemetry.js";

const MAX_BYTES = 10 * 1024 * 1024;

/** Every bearer-bearing request remains on the public Graph v1 endpoint. */
export function graphUrl(path: string): URL {
  const url = new URL(
    path.startsWith("/") ? `https://graph.microsoft.com/v1.0${path}` : path,
  );
  if (
    url.origin !== "https://graph.microsoft.com" ||
    url.username ||
    url.password ||
    url.hash ||
    !/^\/v1\.0\/(me(?:\/|$)|drives\/)/.test(url.pathname)
  )
    throw invalidUrl();

  return url;
}

@injectable()
export class MicrosoftGraphGatewayImpl implements MicrosoftGraphGateway {
  async request(
    token: string,
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    body?: Record<string, unknown>,
    signal?: AbortSignal,
    headers?: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    const response = await fetch(graphUrl(path), {
      method,
      redirect: "error",
      signal: combineSignal(signal),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        Prefer: 'outlook.body-content-type="text"',
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

    if (!response.ok) {
      await response.body?.cancel();

      throw graphFailure(response);
    }
    if (response.status === 202) return { accepted: true, httpStatus: 202 };
    if (response.status === 204) return { httpStatus: 204 };

    const parsed: unknown = JSON.parse(
      (await boundedBody(response)).toString("utf8"),
    );

    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  }

  async listAll(
    token: string,
    path: string,
    signal?: AbortSignal,
    onIncompletePage?: () => void,
  ): Promise<Record<string, unknown>[]> {
    const items: Record<string, unknown>[] = [];
    const collectionPath = graphUrl(path).pathname;
    let next: string | undefined = path;
    const visited = new Set<string>();

    while (next && items.length < 500) {
      signal?.throwIfAborted();
      const candidate = graphUrl(next);
      if (candidate.pathname !== collectionPath) throw invalidUrl();

      const url = candidate.toString();
      if (visited.has(url)) throw invalidUrl();

      visited.add(url);

      const result = await this.request(token, "GET", url, undefined, signal);
      signal?.throwIfAborted();

      const page = collectionPage(result);
      items.push(...page.rows);
      if (page.incomplete) onIncompletePage?.();
      next = page.next;
      if (visited.size >= 20 && next)
        throw new AppError(
          413,
          "Microsoft collection exceeds the supported bound.",
          {
            code: "microsoft_collection_too_large",
          },
        );
    }
    if (next || items.length > 500)
      throw new AppError(
        413,
        "Microsoft collection exceeds the supported bound.",
        {
          code: "microsoft_collection_too_large",
        },
      );

    return items;
  }

  async download(
    token: string,
    path: string,
    signal?: AbortSignal,
  ): Promise<Buffer> {
    const response = await fetch(graphUrl(path), {
      redirect: "manual",
      signal: combineSignal(signal),
      headers: { Authorization: `Bearer ${token}` },
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");

      await response.body?.cancel();
      if (!location) throw invalidUrl();
      // Signed content URLs receive no Graph bearer token, even on subsequent redirects.
      return publicDownload(new URL(location, graphUrl(path)), signal);
    }

    if (!response.ok) {
      await response.body?.cancel();

      throw graphFailure(response);
    }

    return boundedBody(response);
  }
}

function combineSignal(signal?: AbortSignal): AbortSignal {
  return signal
    ? AbortSignal.any([signal, AbortSignal.timeout(30_000)])
    : AbortSignal.timeout(30_000);
}

function collectionPage(result: Record<string, unknown>) {
  const values = result.value;
  const rows = Array.isArray(values) ? values.filter(isObject) : [];
  const link = result["@odata.nextLink"];
  const malformedLink = link != null && typeof link !== "string";
  return {
    rows,
    incomplete: !Array.isArray(values) || values.length !== rows.length || malformedLink,
    next: typeof link === "string" ? graphUrl(link).toString() : undefined,
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function invalidUrl(): AppError {
  return new AppError(400, "Invalid Microsoft resource URL.", {
    code: "microsoft_invalid_url",
  });
}

async function boundedBody(response: Response): Promise<Buffer> {
  if (Number(response.headers.get("content-length")) > MAX_BYTES) {
    await response.body?.cancel();

    throw tooLarge();
  }

  const chunks: Buffer[] = [];
  let length = 0;
  if (!response.body) return Buffer.alloc(0);

  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > MAX_BYTES) throw tooLarge();

    chunks.push(Buffer.from(chunk));
  }

  return Buffer.concat(chunks);
}

function tooLarge(): AppError {
  return new AppError(413, "Microsoft content exceeds the 10 MiB limit.", {
    code: "microsoft_resource_too_large",
  });
}

/** DNS answers are checked and pinned in the request lookup, closing DNS rebinding gaps. */
export async function publicDownload(
  url: URL,
  signal?: AbortSignal,
  redirects = 0,
): Promise<Buffer> {
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    (url.port && url.port !== "443") ||
    url.hash ||
    redirects > 3
  )
    throw invalidUrl();

  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(hostname) && !publicAddress(hostname)) throw invalidUrl();

  return new Promise<Buffer>((resolve, reject) => {
    const request = withPrivateResourceTelemetry(() =>
      httpsRequest(
        url,
        {
          method: "GET",
          signal: combineSignal(signal),
          lookup: (hostname, options, callback) => {
            lookup(
              hostname,
              { all: true, verbatim: true },
              (error, addresses) => {
                if (error) {
                  callback(error, []);

                  return;
                }

                if (
                  !addresses.length ||
                  addresses.some((item) => !publicAddress(item.address))
                ) {
                  callback(invalidUrl(), []);

                  return;
                }

                if (options.all) callback(null, addresses);
                else callback(null, addresses[0].address, addresses[0].family);
              },
            );
          },
        },
        (response) => {
          if (
            response.statusCode &&
            response.statusCode >= 300 &&
            response.statusCode < 400
          ) {
            response.resume();

            if (!response.headers.location) {
              reject(invalidUrl());

              return;
            }

            let destination: URL;

            try {
              destination = new URL(response.headers.location, url);
            } catch {
              reject(invalidUrl());

              return;
            }

            publicDownload(destination, signal, redirects + 1).then(resolve, reject);

            return;
          }

          if (response.statusCode !== 200) {
            response.resume();
            reject(new Error("Microsoft content download failed"));

            return;
          }

          if (Number(response.headers["content-length"]) > MAX_BYTES) {
            response.destroy();
            reject(tooLarge());

            return;
          }

          const chunks: Buffer[] = [];
          let length = 0;
          response.on("data", (chunk: Buffer) => {
            length += chunk.length;

            if (length > MAX_BYTES) {
              response.destroy(tooLarge());

              return;
            }

            chunks.push(chunk);
          });
          response.on("end", () => resolve(Buffer.concat(chunks)));
          response.on("error", reject);
        },
      ),
    );
    request.on("error", reject);
    request.end();
  });
}

export function publicAddress(value: string): boolean {
  try {
    const address = ipaddr.process(value);

    return address.range() === "unicast";
  } catch {
    return false;
  }
}

function graphFailure(response: Response): AppError {
  const status = response.status;

  if (status >= 400 && status < 500 && status !== 408) {
    const code =
      status === 401
        ? "microsoft_reconnect_required"
        : status === 403
          ? "microsoft_permission_denied"
          : status === 404
            ? "microsoft_resource_not_found"
            : status === 412
              ? "calendar_approval_changed"
              : status === 429
                ? "microsoft_throttled"
                : "microsoft_provider_rejected";
    const message =
      status === 429
        ? "Microsoft throttled this request. Wait for Retry-After before a new approved operation."
        : status === 403
          ? "Microsoft denied access. Check the selected account permissions and tenant consent."
          : status === 404
            ? "Microsoft resource was not found or is inaccessible."
            : status === 412
              ? "Calendar event changed. Request a new preview and approval."
              : "Microsoft rejected this request.";

    return new ExternalProviderRejection(
      status === 401 ? 403 : status,
      message,
      code,
      retryAfter(response.headers.get("retry-after")),
    );
  }

  return new AppError(502, "Microsoft Graph request failed.", {
    code: "microsoft_graph_error",
  });
}

function retryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Number(value);

  const duration = (Date.parse(value) - Date.now()) / 1000;

  return Number.isFinite(duration)
    ? Math.max(1, Math.ceil(duration))
    : undefined;
}
