# Responses adapter helpers

The Responses API service and its input, settings, checkpoint and tool adapters
remain in this directory. Related helpers and their tests are grouped by role:

- `approval/` supplies factual consent/execution context and delegates checkpointed
  tool execution through the existing Run approval coordinator. The context does
  not grant authority or establish that an approved operation succeeded.
- `diagnostics/` contains request-shape and approval-context observations,
  including tests at the actual streaming request boundary. Set the backend
  logging level to `debug` to capture these observations. They use bounded,
  safe metadata and omit raw prompts, arguments and outputs. Diagnostic
  failures must not change requests or execution outcomes.

Both streaming and non-streaming continuations use the same approval helpers.
Keep these helpers internal to the provider infrastructure; client-visible
approval state continues to come from the existing Run contracts.
