import type { NavigateFunction } from "react-router-dom";
import { config } from "../config/config";
import type { CompleteCliOAuthAuthorizationRequest } from "../services/AuthService";

function normalizePath(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end -= 1;
  return value.slice(0, end);
}

const isLoopbackHost = (hostname: string) => hostname === "localhost" || hostname === "127.0.0.1";

const getExpectedOAuthAuthorizePath = () => {
  const apiBase = new URL(normalizePath(`${config.apiBaseUrl}${config.apiBasePath}`));
  return `${normalizePath(apiBase.pathname)}/oauth/authorize`;
};

export const isAllowedAbsolutePostLoginRedirect = (redirect: string): boolean => {
  try {
    const redirectUrl = new URL(redirect);
    const apiBase = new URL(normalizePath(`${config.apiBaseUrl}${config.apiBasePath}`));
    const expectedOAuthAuthorizePath = getExpectedOAuthAuthorizePath();

    if (redirectUrl.pathname !== expectedOAuthAuthorizePath) {
      return false;
    }

    if (redirectUrl.origin === apiBase.origin) {
      return true;
    }

    return redirectUrl.protocol === "http:" && isLoopbackHost(redirectUrl.hostname);
  } catch {
    return false;
  }
};

export const getCliOAuthAuthorizeRequest = (redirect: string): CompleteCliOAuthAuthorizationRequest | null => {
  if (!isAllowedAbsolutePostLoginRedirect(redirect)) {
    return null;
  }

  const redirectUrl = new URL(redirect);
  const params = redirectUrl.searchParams;
  const state = params.get("state");
  if (!state) throw new Error("The sign-in request is missing its OAuth state. Restart sign-in from your client.");
  return {
    ...(params.get("native_mode") === "self_hosted" && { native_mode: "self_hosted" as const }),
    client_id: params.get("client_id") ?? "",
    response_type: params.get("response_type") ?? "",
    redirect_uri: params.get("redirect_uri") ?? "",
    code_challenge: params.get("code_challenge") ?? "",
    code_challenge_method: params.get("code_challenge_method") ?? "",
    scope: params.get("scope") ?? undefined,
    state,
  };
};

export const navigateToPostLoginRedirect = (redirect: string, navigate: NavigateFunction) => {
  if (/^https?:\/\//i.test(redirect)) {
    if (isAllowedAbsolutePostLoginRedirect(redirect)) {
      window.location.assign(redirect);
      return;
    }

    navigate("/", { replace: true });
    return;
  }

  navigate(redirect, { replace: true });
};
