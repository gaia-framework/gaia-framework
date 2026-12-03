import { context, createContextKey } from "@opentelemetry/api";

const privateResource = createContextKey("gaia.private-integration-resource");

/** Marks only the provider-issued content request; never changes its authorization or URL. */
export function withPrivateResourceTelemetry<T>(request: () => T): T {
  return context.with(
    context.active().setValue(privateResource, true),
    request,
  );
}

export function isPrivateResourceTelemetry(): boolean {
  return context.active().getValue(privateResource) === true;
}
