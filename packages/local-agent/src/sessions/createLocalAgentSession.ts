import { trimTrailingSlash } from "../transport/urls.js";
import type { CreateLocalAgentSessionOptions, LocalAgentSession } from "../runtime/types.js";

export async function createLocalAgentSession(options: CreateLocalAgentSessionOptions): Promise<LocalAgentSession> {
  const accessKey = options.deviceKey ?? options.apiAccessKey;
  if (!accessKey) {
    throw new Error("Local agent session creation requires apiAccessKey or deviceKey");
  }

  const body: Record<string, unknown> = {};
  if (options.label) body.label = options.label;
  if (options.expiresInMinutes !== undefined) body.expiresInMinutes = options.expiresInMinutes;

  const response = await fetch(`${trimTrailingSlash(options.backendApiUrl)}/sessions/local-agent`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessKey}`,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    throw new Error(await buildCreateSessionError(response));
  }

  return response.json() as Promise<LocalAgentSession>;
}

async function buildCreateSessionError(response: Response): Promise<string> {
  const responseMessage = await readErrorResponse(response);
  const details = responseMessage ? ` (${responseMessage})` : "";
  return `Failed to create local agent session: ${response.status} ${response.statusText}${details}`;
}

async function readErrorResponse(response: Response): Promise<string | undefined> {
  const text = await response.text().catch(() => "");
  if (!text) {
    return undefined;
  }

  try {
    const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
    if (typeof parsed.error === "string") return parsed.error;
    if (typeof parsed.message === "string") return parsed.message;
  } catch {
    // Use the plain response text below.
  }

  return text.length > 200 ? `${text.slice(0, 200)}...` : text;
}
