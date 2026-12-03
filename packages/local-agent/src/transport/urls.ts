export function trimTrailingSlash(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end -= 1;
  return value.slice(0, end);
}

export function buildVerifySessionUrl(backendApiUrl: string): string {
  return `${trimTrailingSlash(backendApiUrl)}/sessions/local-agent/verify`;
}

export function buildActivateMqttCredentialUrl(backendApiUrl: string): string {
  return `${trimTrailingSlash(backendApiUrl)}/connected-devices/credentials/activate-mqtt`;
}

export function deriveLocalAgentWsUrl(backendApiUrl: string): string {
  const url = new URL(backendApiUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

  const segments = url.pathname.split("/").filter(Boolean);
  if (segments.at(-1) === "v1" && segments.at(-2) === "api") {
    segments.splice(segments.length - 2, 2);
  } else if (segments.at(-1) === "api") {
    segments.splice(segments.length - 1, 1);
  }

  url.pathname = `/${[...segments, "local-agent"].join("/")}`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

export function appendSessionId(wsUrl: string, sessionId: string): string {
  const url = new URL(wsUrl);
  url.searchParams.set("sessionId", sessionId);
  return url.toString();
}
