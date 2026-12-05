import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from "inversify";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import CoreTypes from "../../../../di/types.js";
import { SupportedTool } from "../../../../../domain/models/tools/SupportedTool.js";
import { ToolRegistry } from "../../../../ai/tools/registry/ToolRegistry.js";
import { Request, Response } from "express";
import { providerToolCatalog } from "../../../../services/tools/providerToolCatalog.js";

@injectable()
export class ToolsController {
  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ToolRegistry) private readonly toolRegistry: ToolRegistry,
    @inject(CoreTypes.ConfigService) private readonly config?: ConfigService,
  ) {
  }

  async list(_: Request, res: Response) {
    try {
      const gaiaTools: SupportedTool[] = this.toolRegistry.getAllSupportedTools();
      const providerTools: SupportedTool[] = this.retrieveLLMProviderTools();

      const tools: SupportedTool[] = [...gaiaTools, ...providerTools];

      res.status(200).json({ tools: tools, totalResults: tools.length });
    }
    catch (error) {
      this.loggerService.error('Error getting my tools:', error);
      res.status(500).json({ error: 'An error occurred while getting my tools' });
    }
  }

  private retrieveLLMProviderTools(): SupportedTool[] {
    return providerToolCatalog(this.config);
  }
}