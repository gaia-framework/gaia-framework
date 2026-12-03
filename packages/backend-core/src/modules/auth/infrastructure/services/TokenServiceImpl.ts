import crypto from "node:crypto";
import jwt, { type JwtPayload } from "jsonwebtoken";
import { v4 as uuidv4 } from "uuid";
import type {
  AccessTokenClaims,
  BearerTokenValidation,
  TokenService,
} from "../../../../shared/interfaces/TokenService.js";
import type { BearerTokenInfo, TokenServiceConfig } from "../../../../shared/types/authTypes.js";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";

const ALGORITHM = "ES256" as const;

export class TokenServiceImpl implements TokenService {
  private readonly publicKeys: ReadonlyMap<string, string>;

  constructor(
    private readonly config: TokenServiceConfig,
    private readonly loggerService: LoggerService,
  ) {
    this.publicKeys = new Map(Object.entries(config.publicKeys));
    this.assertKeyConfiguration();
  }

  generateBearerToken(payload: Record<string, unknown>, expiresIn = this.config.accessTokenLifetimeSeconds): BearerTokenInfo {
    if (!this.config.activeKid || !this.config.privateKeyPem) {
      throw new Error("This process is not configured to issue access tokens");
    }
    const issuedAt = new Date();
    const normalizedPayload = {
      aud: this.config.audience,
      token_use: "access",
      jti: uuidv4(),
      nbf: Math.floor(issuedAt.getTime() / 1000),
      ...payload,
    };
    const token = jwt.sign(normalizedPayload, this.config.privateKeyPem, {
      algorithm: ALGORITHM,
      expiresIn,
      issuer: this.config.jwtIssuer,
      keyid: this.config.activeKid,
      noTimestamp: false,
    });
    return {
      token,
      type: "bearer",
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + expiresIn * 1000),
    };
  }

  validateBearerToken(token: string): BearerTokenValidation {
    if (!token) return { isValid: false, error: "missing_token" };
    try {
      const decodedHeader = jwt.decode(token, { complete: true });
      const kid = typeof decodedHeader?.header?.kid === "string" ? decodedHeader.header.kid : undefined;
      const publicKey = kid ? this.publicKeys.get(kid) : undefined;
      if (!publicKey || decodedHeader?.header?.alg !== ALGORITHM) {
        return { isValid: false, error: "invalid_token" };
      }
      const decoded = jwt.verify(token, publicKey, {
        issuer: this.config.jwtIssuer,
        algorithms: [ALGORITHM],
        clockTolerance: this.config.clockToleranceSeconds,
      }) as JwtPayload;
      if (typeof decoded.sub !== "string"
        || typeof decoded.aud !== "string"
        || typeof decoded.token_use !== "string"
        || typeof decoded.jti !== "string") {
        return { isValid: false, error: "invalid_token" };
      }
      return { isValid: true, decoded: decoded as AccessTokenClaims };
    } catch {
      this.loggerService.warn("Bearer token validation failed", { category: "invalid_token" });
      return { isValid: false, error: "invalid_token" };
    }
  }

  getJwks(): { keys: Record<string, unknown>[] } {
    return {
      keys: [...this.publicKeys.entries()].map(([kid, pem]) => ({
        ...(crypto.createPublicKey(pem).export({ format: "jwk" }) as Record<string, unknown>),
        kid,
        use: "sig",
        alg: ALGORITHM,
      })),
    };
  }

  private assertKeyConfiguration(): void {
    if (this.publicKeys.size === 0) throw new Error("At least one access token verification key is required");
    if (!this.config.privateKeyPem) return;
    if (!this.config.activeKid || !this.publicKeys.has(this.config.activeKid)) throw new Error("Access token signing key configuration is incomplete");
    const activePublic = crypto.createPublicKey(this.publicKeys.get(this.config.activeKid)!);
    const derivedPublic = crypto.createPublicKey(this.config.privateKeyPem);
    const left = activePublic.export({ format: "der", type: "spki" });
    const right = derivedPublic.export({ format: "der", type: "spki" });
    if (left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
      throw new Error("The active access token private key does not match its public key");
    }
  }
}
