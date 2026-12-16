---
"@gaia-framework/backend-core": patch
---

Bind new Docker GUI workspace VNC ports to 127.0.0.1 by default. For direct remote viewers, configure workspace-executor.vncBindAddress on a protected network. Existing containers keep their bindings until replaced.
