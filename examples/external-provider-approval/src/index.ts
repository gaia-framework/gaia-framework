import path from "node:path";
import { fileURLToPath } from "node:url";
import { createGaiaBackend } from "@gaia-framework/backend-core";
import {
  AcmeApprovalProvider,
  acmeContinuationCodec,
  type AcmeContinuation,
} from "./AcmeApprovalProvider.js";
import { tools } from "./tools.js";

const exampleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.env.GAIA_FRAMEWORK_CONFIG_DIR ??= path.resolve(exampleRoot, "../backend-app-starter");

await createGaiaBackend()
  .addTools(tools)
  .addLLMProviderFactory<AcmeContinuation>({
    id: "acme",
    toolApprovals: { continuationCodec: acmeContinuationCodec },
    create: runtime => new AcmeApprovalProvider(runtime.toolCalls),
  })
  .start();
