# External Provider Approval Example

This deterministic provider demonstrates the public approval-aware extension boundary. It receives
only a provider-scoped tool-call coordinator, emits GAIA lifecycle events, and converts canonical
outcomes into its own final response. It never receives repositories, encryption keys, or the raw
tool executor.

The example reuses the disposable configuration from `examples/backend-app-starter`. Generate and
load the development authorization values described there, then set a stable continuation key and
start the example:

```powershell
$env:TOOL_APPROVALS_PROVIDER_CONTINUATION_ENCRYPTION_KEY = `
  node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
$env:DEFAULT_MODEL = "acme/approval-fixture"
yarn workspace @gaia-framework/external-provider-approval-example build
yarn workspace @gaia-framework/external-provider-approval-example start
```

Enable both fixture functions for a Run. The safe lookup executes once, the send action waits for
the ordinary GAIA approval card, and approval or rejection resumes the same Run from encrypted
provider continuation. This is a development fixture; replace its deterministic provider request
and result formatting with the external provider's real typed protocol.
