import { expect } from "chai";
import { rejects } from "node:assert/strict";
import sinon from "sinon";
import type OpenAI from "openai";
import type { CohereClient } from "cohere-ai";
import { ConfigService } from "@gaia-framework/config";
import { createEmbeddingSpace, DEFAULT_EMBEDDING_PROFILE, type EmbeddingInputPurpose } from "../../../../domain/models/embeddings/EmbeddingProfile.js";
import { CohereEmbeddingService } from "./cohere/CohereEmbeddingService.js";
import { GoogleAIEmbeddingService } from "./google/GoogleAIEmbeddingService.js";
import { OpenAIEmbeddingService } from "./openai/OpenAIEmbeddingService.js";

describe("current embedding provider adapters", () => {
  function config(values: Readonly<Record<string, string | boolean>>): sinon.SinonStubbedInstance<ConfigService> {
    const service = sinon.createStubInstance(ConfigService);
    service.getOptionalBoolean.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      return typeof values[key] === "boolean" ? values[key] as boolean : undefined;
    });
    service.getOptionalString.callsFake(configPath => {
      const key = typeof configPath === 'string' ? configPath : configPath.join('.');

      return typeof values[key] === "string" ? values[key] as string : undefined;
    });
    return service;
  }

  function space(model: string, dimension: number) {
    return createEmbeddingSpace({ ...DEFAULT_EMBEDDING_PROFILE, id: `${model}-${dimension}`, model, dimension });
  }

  it("does not require Google or Cohere credentials while disabled", () => {
    const disabled = config({});
    expect(() => new GoogleAIEmbeddingService(disabled)).not.to.throw();
    expect(() => new CohereEmbeddingService(disabled)).not.to.throw();
  });

  for (const [model, dimensions] of [
    ["text-embedding-3-small", [256, 512, 1024, 1536]],
    ["text-embedding-3-large", [256, 512, 1024, 1536, 3072]],
  ] as const) {
    for (const dimension of dimensions) {
      it(`sends the exact OpenAI ${model} ${dimension}-dimension request`, async () => {
        const create = sinon.stub().resolves({ data: [{ embedding: Array.from({ length: dimension }, () => 0.5) }] });
        const client = { embeddings: { create } } as unknown as OpenAI;
        const service = new OpenAIEmbeddingService(client, config({ "ai.embeddings.providers.openai.enabled": true }));
        const resolvedSpace = space(`openai/${model}`, dimension);

        await service.embed({ text: "hello", space: resolvedSpace, purpose: "document" });

        expect(create.calledOnce).to.equal(true);
        expect(create.firstCall.args[0]).to.deep.equal({ model, input: "hello", dimensions: dimension, encoding_format: "float" });
      });
    }
  }

  it("isolates Vertex embedding spaces even when both platforms offer the same native model", async () => {
    const service = new GoogleAIEmbeddingService(config({
      "ai.vertex.project": "smoke", "ai.vertex.location": "global", "ai.embeddings.providers.vertex.enabled": true,
    }), "vertex");
    const embedContent = sinon.stub().resolves({ embeddings: [{ values: [1] }] });
    Object.defineProperty(service, "client", { value: { models: { embedContent } } });

    const [vertex] = await service.createEmbedding("hello", "gemini-embedding-001");
    const developerSpace = space("google/gemini-embedding-001", 3072);

    expect(vertex.model).to.equal("vertex/gemini-embedding-001");
    expect(vertex.embeddingSpaceKey).not.to.equal(developerSpace.key);
    expect(service.getEmbeddingModels().every(model => model.provider === "vertex")).to.equal(true);

    await rejects(service.embed({ text: "hello", space: developerSpace, purpose: "document" }), { code: "embedding_configuration_error" });

    expect(embedContent.calledOnce).to.equal(true);
  });

  for (const [location, available, unavailable] of [
    ["eu", "gemini-embedding-2", "gemini-embedding-001"],
    ["us-central1", "gemini-embedding-001", "gemini-embedding-2"],
  ]) {
    it(`uses the embedding location override for catalog and direct requests in ${location}`, async () => {
      const service = new GoogleAIEmbeddingService(config({
        "ai.vertex.project": "smoke", "ai.vertex.location": "global",
        "ai.embeddings.providers.vertex.enabled": true, "ai.embeddings.providers.vertex.location": location,
      }), "vertex");

      expect(service.getEmbeddingModels().map(model => model.providerModel)).to.deep.equal([available]);

      await rejects(service.createEmbedding("hello", unavailable), { code: "embedding_configuration_error" });
      await rejects(service.embed({ text: "hello", purpose: "query", space: space("vertex/" + unavailable, 768) }), { code: "embedding_configuration_error" });
    });
  }

  for (const model of ["gemini-embedding-001", "gemini-embedding-2"] as const) {
    for (const dimension of [768, 1536, 3072] as const) {
      for (const purpose of ["document", "query"] as const satisfies readonly EmbeddingInputPurpose[]) {
        it(`maps Google ${model} ${dimension} ${purpose} requests`, async () => {
          const embedContent = sinon.stub().resolves({ embeddings: [{ values: Array.from({ length: dimension }, () => 0.5) }] });
          const service = new GoogleAIEmbeddingService(config({
            "ai.embeddings.providers.google.enabled": true,
            "ai.embeddings.providers.google.apiKey": "test-key",
          }));
          Object.defineProperty(service, "client", { value: { models: { embedContent } } });
          const resolvedSpace = space(`google/${model}`, dimension);

          await service.embed({ text: "hello", space: resolvedSpace, purpose });

          const request = embedContent.firstCall.args[0] as Record<string, unknown>;
          expect(request.model).to.equal(model);
          expect((request.config as Record<string, unknown>).outputDimensionality).to.equal(dimension);
          if (model === "gemini-embedding-001") {
            expect((request.config as Record<string, unknown>).taskType).to.equal(purpose === "query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT");
            expect(request.contents).to.equal("hello");
          } else {
            expect((request.config as Record<string, unknown>).taskType).to.be.undefined;
            expect(request.contents).to.equal(`${purpose === "query" ? "retrieval_query" : "retrieval_document"}: hello`);
          }
        });
      }
    }
  }

  for (const dimension of [256, 512, 1024, 1536] as const) {
    for (const purpose of ["document", "query"] as const satisfies readonly EmbeddingInputPurpose[]) {
      it(`maps Cohere embed-v4.0 ${dimension} ${purpose} requests`, async () => {
        const embed = sinon.stub().resolves({ embeddings: { float: [Array.from({ length: dimension }, () => 0.5)] } });
        const service = new CohereEmbeddingService(config({
          "ai.embeddings.providers.cohere.enabled": true,
          "ai.embeddings.providers.cohere.apiKey": "test-key",
        }));
        sinon.stub(service["clientLoader"]!, "getClient").resolves({ v2: { embed } } as unknown as CohereClient);
        const resolvedSpace = space("cohere/embed-v4.0", dimension);

        await service.embed({ text: "hello", space: resolvedSpace, purpose });

        expect(embed.firstCall.args[0]).to.deep.equal({
          texts: ["hello"],
          model: "embed-v4.0",
          inputType: purpose === "query" ? "search_query" : "search_document",
          embeddingTypes: ["float"],
          outputDimension: dimension,
        });
      });
    }
  }
});
