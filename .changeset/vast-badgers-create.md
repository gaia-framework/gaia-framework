---
"@gaia-framework/backend-core": minor
"@gaia-framework/core-sdk": minor
---

Pin chats, page through long transcripts, open sources from earlier conversations and find voice sessions with outstanding questions.

Use `conversations.setPin` with the displayed pin revision and `messages.getPage` when the server advertises paging. Existing array reads remain available. The backend can also limit history reads for plain-text Runs and rebuild the affected part of a recall index in batches.
