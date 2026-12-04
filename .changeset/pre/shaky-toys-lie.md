---
"@gaia-framework/backend-core": major
"@gaia-framework/core-sdk": minor
---

Replace GPT-Live-1 with GPT-Live-1.1 and its 38 voices. Clients that explicitly request the old ID must select `openai:gpt-live-1.1` for new calls. Calls started on the retired model remain readable in history and require a new call to resume speaking. Media workers can optionally enable WebRTC standby. Live session snapshots expose a saved caption's conversation sequence so clients can order captions and tool results after reconnecting.

Verified tool receipts use the selected call voice and require access to `gpt-transcribe`. Voices such as Halo use a second GPT Live session briefly while the receipt is rendered.
