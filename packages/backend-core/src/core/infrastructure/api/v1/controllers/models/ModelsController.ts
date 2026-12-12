import { inject, injectable } from "inversify";
import { LoggerService } from "../../../../../domain/ports/services/LoggerService.js";
import { ModelAppService } from "../../../../../application/services/models/ModelAppService.js";
import { ModelType } from "../../../../../domain/types/ModelType.js";
import CoreTypes from "../../../../di/types.js";
import { LLMInfoDto } from "../../../../../application/dtos/llms/responses/LLMInfoDto.js";
import { Request, Response } from "express";
import { ImageGenerationModelInfo } from "../../../../../domain/models/images/ImageGenerationModelInfo.js";
import { EmbeddingModelInfo } from "../../../../../domain/models/embeddings/EmbeddingModelInfo.js";
import { VideoGenerationModelInfo } from "../../../../../domain/models/videos/VideoGenerationModelInfo.js";
import { ModelInfo } from "../../../../../domain/models/models/ModelInfo.js";
import { legacyInputModalities, modelCatalogMediaType } from "../../routers/models/catalogRepresentation.js";

export interface ModelsResponse {
  models: ModelInfo[];
  defaultModel: string;
}

@injectable()
export class ModelsController {
  constructor(
    @inject(CoreTypes.ModelAppService) private readonly modelAppService: ModelAppService,
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService
  ) {
  }

  public async getModels(req: Request, res: Response) {
    try {
      let type: ModelType | undefined;
      const allowedTypes = Object.values(ModelType);

      if (typeof req.query.type === "string") {
        if (!allowedTypes.includes(req.query.type as ModelType)) {
          res.status(400).json({ error: `Invalid type '${req.query.type}'. Allowed types are ${allowedTypes.join(', ')}` });
          return;
        }
        type = req.query.type as ModelType;
      }

      const models = await this.modelAppService.getModels(type);
      const expanded = req.accepts(['application/json', modelCatalogMediaType]) === modelCatalogMediaType;
      const modelsResponse: ModelsResponse = {
        models: expanded ? models : models.map(model => {
          if (model.type !== 'llm') return model;

          const { supportsFastMode: _fast, videoUnderstanding: _videoUnderstanding, inputLimits: _inputLimits, supportsAgenticVideo: _agenticVideo, supportedHostedTools: _hostedTools, inputModalities, ...legacy } = model;

          return inputModalities
            ? { ...legacy, inputModalities: inputModalities.filter(value => legacyInputModalities.some(known => known === value)) }
            : legacy;
        }),
        defaultModel: this.modelAppService.getDefaultModel(),
      };
      res.vary('Accept');
      res.type(expanded ? modelCatalogMediaType : 'application/json').status(200).send(modelsResponse);
    } catch (error) {
      this.loggerService.error('Error getting models:', error);
      res.status(500).json({ error: `An error occurred while getting the models: ${error}` });
    }
  }

  async getImageModels(_: Request, res: Response): Promise<void> {
    try {
      const models: ImageGenerationModelInfo[] = await this.modelAppService.getImageModels();
      res.status(200).json({ models });
    } catch (error) {
      this.loggerService.error('Error getting image models:', error);
      res.status(500).json({ error: `An error occurred while getting the image models: ${error}` });
    }
  }

  async getEmbeddingModels(_: Request, res: Response): Promise<void> {
    try {
      const models: EmbeddingModelInfo[] = await this.modelAppService.getEmbeddingModels();
      res.status(200).json({ models });
    } catch (error) {
      this.loggerService.error('Error getting embedding models:', error);
      res.status(500).json({ error: `An error occurred while getting the embedding models: ${error}` });
    }
  }

  async getLLMModels(_: Request, res: Response): Promise<void> {
    try {
      const models: LLMInfoDto[] = await this.modelAppService.getLLMModels();
      const modelsResponse: ModelsResponse = {
        models,
        defaultModel: this.modelAppService.getDefaultModel(),
      };
      res.status(200).send(modelsResponse);
    } catch (error) {
      this.loggerService.error('Error getting models:', error);
      res.status(500).json({ error: `An error occurred while getting the models: ${error}` });
    }
  }

  async getVideoModels(_: Request, res: Response): Promise<void> {
    try {
      const models: VideoGenerationModelInfo[] = await this.modelAppService.getVideoModels();
      res.status(200).json({ models });
    } catch (error) {
      this.loggerService.error('Error getting video models:', error);
      res.status(500).json({ error: `An error occurred while getting the video models: ${error}` });
    }
  }
}
