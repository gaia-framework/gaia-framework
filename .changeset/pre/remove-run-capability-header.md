---
"@gaia-framework/backend-core": major
"@gaia-framework/core-sdk": none
---

Remove the deprecated `X-GAIA-Capabilities` header from the Run API reference and browser CORS allowlist. Omit it from cross-origin requests. Chat Runs use the saved conversation or assistant delegation preference subject to server policy.
