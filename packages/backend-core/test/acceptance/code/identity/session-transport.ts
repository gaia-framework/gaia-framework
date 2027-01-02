// The loopback TLS fixture and fetch clients exercise the same identity flows.
export interface SessionPayload {
  linkToken?: string;
  challengeToken?: string;
  csrfToken?: string;
  nonce?: string;
  linked?: boolean;
  requiresTotp?: boolean;
  otpauthUri?: string;
  authenticatorId?: string;
  reason?: string;
  targets?: unknown[];
  code?: string;
  token?: string;
  id?: string;
  verificationCode?: string;
  challenge?: string;
  devices?: { id: string }[];
}

export type SessionCall = (path: string, body?: unknown, token?: string) => Promise<SessionPayload>;

export interface SessionReply {
  status: number;
  cookies: string[];
  json(): Promise<SessionPayload>;
}

export type SessionTransport = (
  url: string,
  options: { headers: Record<string, string>; method?: string; body?: string },
) => Promise<SessionReply>;

export function sessionReply(response: Response): SessionReply {
  return {
    status: response.status,
    cookies: response.headers.getSetCookie(),
    json: async () => (await response.json()) as SessionPayload,
  };
}

export const fetchSession: SessionTransport = async (url, options) => sessionReply(await fetch(url, options));
