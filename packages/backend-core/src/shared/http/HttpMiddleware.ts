import type { RequestHandler } from "express";

export interface AuthenticationMiddleware {
  readonly authenticate: RequestHandler;
}

/** Existing auth adapter verifies a current human session and cookie CSRF for unsafe methods. */
export interface HumanSessionAuthenticationMiddleware extends AuthenticationMiddleware {
  readonly authenticateHumanSession: RequestHandler;
}

export interface AuthorizationMiddleware {
  readonly authorize: RequestHandler;
}
