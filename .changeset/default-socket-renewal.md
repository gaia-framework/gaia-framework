---
"@gaia-framework/backend-core": minor
---

Enable automatic renewal by default for supported user-session, Live and Realtime WebSockets. A capable client can refresh GAIA authorization without reconnecting the call. Set `auth.websocketRenewal.enabled` to `false` to restore authenticated reconnect for new connections. Older clients keep their existing behavior.
