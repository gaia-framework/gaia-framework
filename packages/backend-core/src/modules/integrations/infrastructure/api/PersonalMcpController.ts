import { customMcpInput } from "../../../../shared/interfaces/CustomMcpServer.js";
import type { Request, Response } from "express";
import type { AuthenticatedRequest } from "../../../../shared/types/authTypes.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import type { PersonalMcpAccounts } from "../../../../shared/interfaces/PersonalMcpAccounts.js";
import { appleMcpProviderReturn, appleMcpReceipt, personalMcpCallback, personalMcpId } from "./requests/PersonalMcpRequests.js";

export class PersonalMcpController {
  constructor(private readonly accounts: PersonalMcpAccounts) {}

  list = (req: Request, res: Response) => this.respond(req, res, async userId => ({ servers: await this.accounts.list(userId) }));

  custom = (req: Request, res: Response) => this.respond(req, res, async owner => ({
    ...(this.accounts.custom?.policy() ?? { mode: "approved-origins", origins: [] }), servers: await this.accounts.custom?.list(owner) ?? [],
  }));

  save = (req: Request, res: Response) => this.respond(req, res, async owner => {
    const input = customMcpInput.safeParse(req.body);
    if (!input.success) throw new AppError(400, "Invalid personal MCP endpoint settings.");
    if (!this.accounts.custom) throw new AppError(403, "Personal MCP endpoints are disabled.");
    return this.accounts.custom.save(owner, input.data);
  });

  remove = (req: Request, res: Response) => this.respond(req, res, async owner => {
    await this.accounts.custom?.remove(owner, this.id(req));
    return { connected: false };
  });

  start = (req: Request, res: Response) => this.respond(req, res, userId => this.accounts.start(userId, this.id(req), (req as AuthenticatedRequest).clientId, (req as AuthenticatedRequest).sessionId));

  complete = (req: Request, res: Response) => this.respond(req, res, async userId => {
    const input = personalMcpCallback.safeParse(req.body);
    if (!input.success) throw new AppError(400, "Invalid MCP authorization response.");
    await this.accounts.finish(userId, this.id(req), input.data.state, input.data.code, input.data.issuer);
    return { connected: true };
  });

  appleReturn = async (req: Request, res: Response) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    const input = appleMcpProviderReturn.safeParse(req.query);
    if (!input.success) { res.status(400).type("text/plain").send("Invalid MCP authorization response."); return; }
    try {
      const { state, code, error, iss } = input.data;
      const receipt = await this.accounts.appleReturn({ state, code, error, issuer: iss });
      const target = new URL("com.gaiaframework.gaia:/mcp/callback");
      target.search = new URLSearchParams({ state, receipt }).toString();
      res.location(target.href).status(302).end();
    } catch {
      res.status(400).type("text/plain").send("Could not resume this connection. Start again in GAIA.");
    }
  };

  redeemApple = (req: AuthenticatedRequest, res: Response) => this.respond(req, res, async userId => {
    if (req.clientId !== "gaia-ios" || !req.sessionId) throw new AppError(403, "An iOS session is required.");
    const input = appleMcpReceipt.safeParse(req.body);
    if (!input.success) throw new AppError(400, "Invalid MCP receipt.");
    const outcome = await this.accounts.redeemApple(userId, this.id(req), req.sessionId, input.data.state, input.data.receipt);
    return { outcome };
  });

  disconnect = (req: Request, res: Response) => this.respond(req, res, async userId => {
    await this.accounts.disconnect(userId, this.id(req));
    return { connected: false };
  });

  private id(req: Request) {
    const id = personalMcpId.safeParse(req.params.serverId);
    if (!id.success) throw new AppError(400, "Invalid MCP server ID.");
    return id.data;
  }

  private async respond(req: Request, res: Response, action: (userId: string) => Promise<unknown>) {
    res.set("Cache-Control", "no-store");
    try {
      const userId = (req as AuthenticatedRequest).userId;
      if (!userId) throw new AppError(401, "Authentication required.");
      res.json(await action(userId));
    } catch (error) {
      const failure = error instanceof AppError ? error : new AppError(502, "The MCP connection request failed.");
      res.status(failure.statusCode).json({ error: failure.message });
    }
  }
}
