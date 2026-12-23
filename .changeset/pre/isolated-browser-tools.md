---
"@gaia-framework/backend-core": patch
---

Isolate each Puppeteer tool call in its own browser context and restrict navigation and network requests to public web destinations. Operators can add blocked address ranges with `tools.puppeteer.blockedCidrs` and require Chromium sandboxing on supported Linux hosts with `tools.puppeteer.requireSandbox`.
