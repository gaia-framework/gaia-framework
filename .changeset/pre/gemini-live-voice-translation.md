---
"@gaia-framework/backend-core": major
"@gaia-framework/core-sdk": minor
"@gaia-framework/browser-sdk": minor
---

Use Gemini 4 Live by default for Google voice calls and add Gemini 4 Live Translate. Applications that explicitly select `gemini-3.1-flash-live-preview` or `gemini-2.5-flash-native-audio-preview-12-2025` must switch to `gemini-4-live` or omit the model. Gemini 3.8 Live and Gemini 3.8 Live Extended Thinking remain available. Gemini voice pauses approval-gated tools for the signed-in caller to approve or reject in GAIA. Expose available translation providers, models, and target languages through the Speech API and SDK. Remove the deprecated Gemini 4 Argon chat model from the Google catalog. Applications that select Argon should switch to Gemini 4 Carbon or Neon.
