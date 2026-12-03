import { lookup } from "node:dns";
import { isIP } from "node:net";
import ipaddr from "ipaddr.js";
import { Agent } from "undici";

export const maxBytes = 2 * 1024 * 1024;

// Routing prefixes for the public-only policy, never connection targets.
const globalUnicast = ipaddr.parseCIDR("2000::/3");
const excludedIPv6 = ["2001::/23", "2002::/16", "3fff::/20"].map(cidr => ipaddr.parseCIDR(cidr));

export function publicAddress(address) {
  const ip = ipaddr.parse(address);
  if (ip.range() !== "unicast") return false;
  if (ip.kind() === "ipv4") return true;
  return ip.match(globalUnicast) && !excludedIPv6.some(prefix => ip.match(prefix));
}

// Node connects to the answers checked here. There is no second DNS resolution.
export function checkedLookup(resolve = lookup) {
  return (host, options, callback) => {
    resolve(host, { all: true, verbatim: true }, (error, answers) => {
      if (error) return callback(error);
      if (!answers.length || !answers.every(answer => publicAddress(answer.address))) {
        return callback(new Error("MCP requires public network addresses"));
      }
      const usable = answers.filter(answer => !options.family || answer.family === options.family);
      if (!usable.length) return callback(new Error("No usable MCP address"));
      if (options.all) return callback(null, usable);
      callback(null, usable[0].address, usable[0].family);
    });
  };
}

const publicNetwork = new Agent({ connections: 4, maxOrigins: 128, connect: { timeout: 5000, lookup: checkedLookup() } });

export function validateEndpoint(input, privateOrigins = []) {
  const url = new URL(input);
  const trusted = privateOrigins.includes(url.origin);
  if (url.username || url.password || url.hash || !(url.protocol === "https:" || trusted && url.protocol === "http:")) {
    throw new Error("MCP requires an HTTPS endpoint without embedded credentials");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!trusted && isIP(host) && !publicAddress(host)) throw new Error("MCP requires a public address");
  return url;
}

export function publicEndpointAllowed(endpoint, policy) {
  try {
    const url = validateEndpoint(endpoint);
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    if (/[?#]/.test(url.href) || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return false;
    return policy.mode === "any-public-https" || policy.mode === "approved-origins" && policy.origins.includes(url.origin);
  } catch { return false; }
}

export async function verifyPublicHost(endpoint) {
  const host = validateEndpoint(endpoint).hostname.replace(/^\[|\]$/g, "");
  if (!isIP(host)) await new Promise((resolve, reject) =>
    checkedLookup()(host, { all: true }, error => error ? reject(error) : resolve()));
}

export function scopedFetch(endpoint, privateOrigins = []) {
  const origin = validateEndpoint(endpoint, privateOrigins).origin;
  return async (input, init = {}) => {
    const url = validateEndpoint(input instanceof Request ? input.url : input, privateOrigins);
    if (url.origin !== origin) throw new Error("MCP endpoint origin changed");
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), 30000).unref();
    const signals = [deadline.signal, init.signal, input instanceof Request && input.signal].filter(Boolean);
    let response;
    try {
      response = await fetch(input, { ...init, redirect: "error", signal: AbortSignal.any(signals),
        ...(!privateOrigins.includes(origin) && { dispatcher: publicNetwork }) });
    } catch (error) { clearTimeout(timer); throw error; }
    if (!response.body) { clearTimeout(timer); return response; }
    let size = 0;
    const body = response.body.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > maxBytes) throw new Error("MCP response is too large");
        controller.enqueue(chunk);
      },
      flush() { clearTimeout(timer); },
    }));
    return new Response(body, { status: response.status, headers: response.headers, statusText: response.statusText });
  };
}
