---
"@gaia-framework/backend-core": minor
---

Separate Local Docker workspace commands from runner credentials, managed Git authentication and desktop passwords. Upgrade the backend and both executor images together after retaining active workspaces. Existing workspaces keep their files and move to a private command journal on first attachment. The built-in profile is now `local-docker` and still recognizes `legacy-docker`.
