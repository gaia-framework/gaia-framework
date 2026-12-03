import type { ToolReference } from "../../../../domain/models/tools/ToolReference.js";
import type { ToolRegistry } from "./ToolRegistry.js";

type RealtimeToolRegistry = Pick<ToolRegistry, "getAllSchemas" | "getSchemasForFunctionNames">
  & Partial<Pick<ToolRegistry, "requiresDurableRunForFunction">>;

/** Legacy provider sockets have no durable paid-operation authority. */
export function directRealtimeToolSchemas(registry: RealtimeToolRegistry, references?: readonly ToolReference[] | null) {
  const schemas = Array.isArray(references)
    ? registry.getSchemasForFunctionNames(references.map(reference => reference.name))
    : registry.getAllSchemas();

  return schemas.filter(schema => registry.requiresDurableRunForFunction?.(schema.name) !== true);
}
