import "../config/env.js";
import { initializeGaiaTelemetry } from "@gaia-framework/backend-core/instrumentation";

await initializeGaiaTelemetry();
const { backfillConversationRecall } = await import("@gaia-framework/backend-core");
await backfillConversationRecall();
