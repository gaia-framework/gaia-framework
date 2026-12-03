import { inject, injectable, optional } from "inversify";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { LocalAgentToolService } from "../../../../ai/tools/implementations/localagent/LocalAgentToolService.js";
import CoreTypes from "../../../../di/types.js";
import { TokenService } from "../../../../../../shared/interfaces/TokenService.js";
import { SharedTypes } from "../../../../../../shared/di/types.js";
import { CreateLocalAgentSessionRequestSchema, VerifyLocalAgentSessionRequestSchema } from "../../requests/sessions/VerifyLocalAgentSessionRequestSchema.js";
import { VerifyLocalAgentSessionDto } from "../../../../../application/dtos/sessions/requests/VerifyLocalAgentSessionDto.js";
import { Request, Response } from "express";
import { BearerTokenInfo } from "../../../../../../shared/types/authTypes.js";
import { v4 as uuidv4 } from "uuid";
import { ConnectedDeviceCredentialAuthService, ConnectedDeviceCredentialPrincipal } from "../../../../../../shared/application/services/devices/ConnectedDeviceCredentialAuthService.js";
import type { UserService } from '../../../../../../modules/user/domain/services/UserService.js';
import UserTypes from '../../../../../../modules/user/infrastructure/di/types.js';

interface LocalAgentSessionPrincipal {
  userId: string;
  deviceId?: string;
  keyPrefix?: string;
  source: "user" | "device_key";
}

@injectable()
export class SessionsController {
  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.LocalAgentToolService) private readonly localAgentToolService: LocalAgentToolService,
    @inject(SharedTypes.TokenService) private readonly tokenService: TokenService,
    @inject(UserTypes.UserService) private readonly userService: UserService,
    @inject(SharedTypes.ConnectedDeviceCredentialAuthService) @optional() private readonly deviceCredentialAuthService?: ConnectedDeviceCredentialAuthService,
  ) {
  }

  async verifyLocalAgentSession(req: Request, res: Response) {
    const parseResult = VerifyLocalAgentSessionRequestSchema.safeParse(req.body);

    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error });
      return;
    }

    const principal = await this.resolveLocalAgentPrincipal(req, res);
    if (!principal) {
      return;
    }

    const { sessionId } = parseResult.data as VerifyLocalAgentSessionDto;

    this.loggerService.info(`Verifying local agent session ID: ${sessionId}`);

    try {
      const userId = await this.localAgentToolService.verifySession(sessionId);
      if (!userId || userId === "") {
        this.loggerService.warn(`Local agent session verification rejected: sessionId=${sessionId}, reason=invalid_session`);
        res.status(404).json({ message: 'Invalid local agent session ID' });
        return;
      }

      if (userId !== principal.userId) {
        this.loggerService.warn(`Local agent session verification rejected: sessionId=${sessionId}, userId=${principal.userId}, reason=wrong_owner`);
        res.status(403).json({ message: 'Local agent session does not belong to the authenticated user' });
        return;
      }

      const session = this.localAgentToolService.getSessionById(sessionId);
      if (principal.deviceId && session?.deviceId !== principal.deviceId) {
        this.loggerService.warn(`Local agent session verification rejected: sessionId=${sessionId}, deviceId=${principal.deviceId}, reason=wrong_device`);
        res.status(403).json({ message: 'Local agent session does not belong to the authenticated device' });
        return;
      }

      const user = await this.userService.findByUserId(userId);
      if (user?.status !== 'active') {
        res.status(401).json({ message: 'User session is no longer active' });
        return;
      }

      const token: BearerTokenInfo = this.tokenService.generateBearerToken({
        sub: userId,
        gaiaSessionVersion: user.authSessionVersion ?? 0,
        aud: "gaia.local_agent",
        scope: "local_agent.connect",
        token_use: "local_agent",
        local_agent_session_id: sessionId,
        connected_device_id: session?.deviceId ?? principal.deviceId,
        jti: uuidv4(),
      }, 600);

      res.json({
        type: "bearer",
        access_token: token.token,
        expires_in: 600
      });
      this.loggerService.info(`Local agent session verification accepted: sessionId=${sessionId}, userId=${userId}`);
    } catch (error: any) {
      this.loggerService.error(`Error verifying local agent session ID: ${error}`);
      if (String(error?.message ?? "").includes("No user found for session")) {
        res.status(404).json({ message: 'Invalid local agent session ID' });
        return;
      }
      res.status(500).json({ message: `Error verifying local agent session ID. ${error.message}` });
    }
  }

  async createLocalAgentSession(req: Request, res: Response) {
    const principal = await this.resolveLocalAgentPrincipal(req, res);
    if (!principal) {
      return;
    }

    const parseResult = CreateLocalAgentSessionRequestSchema.safeParse(req.body ?? {});
    if (!parseResult.success) {
      res.status(400).json({ error: parseResult.error });
      return;
    }

    try {
      const session = await this.localAgentToolService.createSession(principal.userId, {
        ...parseResult.data,
        deviceId: principal.deviceId,
      });
      res.status(201).json(this.localAgentToolService.toSessionView(session));
    } catch (error: any) {
      this.loggerService.error(`Error creating local agent session: ${error}`);
      res.status(500).json({ message: `Error creating local agent session. ${error.message}` });
    }
  }

  private async resolveLocalAgentPrincipal(req: Request, res: Response): Promise<LocalAgentSessionPrincipal | undefined> {
    const authenticatedUserId = (req as any).userId as string | undefined;
    if (authenticatedUserId) {
      return { userId: authenticatedUserId, source: "user" };
    }

    const rawDeviceKey = this.extractDeviceKey(req);
    if (!rawDeviceKey) {
      res.status(401).json({ error: "Unauthorized: Missing userId" });
      return undefined;
    }

    if (!this.deviceCredentialAuthService) {
      res.status(401).json({ error: "Connected device credentials are not available" });
      return undefined;
    }

    try {
      const principal: ConnectedDeviceCredentialPrincipal = await this.deviceCredentialAuthService.authenticateDeviceKey(rawDeviceKey);
      return {
        ...principal,
        source: "device_key",
      };
    } catch (error: any) {
      this.loggerService.warn(`Local agent device-key authentication failed: ${error?.message ?? String(error)}`);
      res.status(error?.statusCode ?? 401).json(error?.toJSON?.() ?? { error: "Invalid connected device credential" });
      return undefined;
    }
  }

  private extractDeviceKey(req: Request): string | undefined {
    const authorization = req.headers.authorization;
    if (!authorization?.startsWith("Bearer ")) {
      return undefined;
    }

    const token = authorization.slice("Bearer ".length).trim();
    return token.startsWith("gdk_") ? token : undefined;
  }

  async listLocalAgentSessions(req: Request, res: Response) {
    const userId = (req as any).userId as string | undefined;
    if (!userId) {
      res.status(401).json({ error: "Unauthorized: Missing userId" });
      return;
    }

    try {
      const sessions = await this.localAgentToolService.listSessionViews(userId);
      res.json({ sessions });
    } catch (error: any) {
      this.loggerService.error(`Error listing local agent sessions: ${error}`);
      res.status(500).json({ message: `Error listing local agent sessions. ${error.message}` });
    }
  }

  async getLocalAgentSession(req: Request, res: Response) {
    const userId = (req as any).userId as string | undefined;
    if (!userId) {
      res.status(401).json({ error: "Unauthorized: Missing userId" });
      return;
    }

    const sessionId = String(req.params.sessionId ?? "");
    if (!sessionId) {
      res.status(400).json({ error: "sessionId is required" });
      return;
    }

    try {
      const session = await this.localAgentToolService.getSessionView(userId, sessionId);
      res.json(session);
    } catch (error: any) {
      this.loggerService.error(`Error getting local agent session: ${error}`);
      res.status(404).json({ message: error.message });
    }
  }

  async disconnectLocalAgentSession(req: Request, res: Response) {
    const userId = (req as any).userId as string | undefined;
    if (!userId) {
      res.status(401).json({ error: "Unauthorized: Missing userId" });
      return;
    }

    const sessionId = String(req.params.sessionId ?? "");
    if (!sessionId) {
      res.status(400).json({ error: "sessionId is required" });
      return;
    }

    try {
      const session = await this.localAgentToolService.disconnectSession(userId, sessionId);
      res.json(session);
    } catch (error: any) {
      this.loggerService.error(`Error disconnecting local agent session: ${error}`);
      res.status(404).json({ message: error.message });
    }
  }

  async deleteLocalAgentSession(req: Request, res: Response) {
    const userId = (req as any).userId as string | undefined;
    if (!userId) {
      res.status(401).json({ error: "Unauthorized: Missing userId" });
      return;
    }

    const sessionId = String(req.params.sessionId ?? "");
    if (!sessionId) {
      res.status(400).json({ error: "sessionId is required" });
      return;
    }

    try {
      await this.localAgentToolService.deleteSession(userId, sessionId);
      res.status(204).send();
    } catch (error: any) {
      this.loggerService.error(`Error deleting local agent session: ${error}`);
      res.status(404).json({ message: error.message });
    }
  }
}
