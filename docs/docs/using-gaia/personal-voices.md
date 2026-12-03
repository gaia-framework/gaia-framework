# Personal voices and optional cloning

Speech → **My voices** lists voices owned by the signed-in GAIA user. Select a voice for
message read-aloud, test it, or delete it. Settings retains the normal TTS provider,
voice, model and volume preferences. Transcription and live translation remain on Speech.
Realtime/Live calls use their own provider voice catalog; personal clones do not replace it.

## Enable cloning deliberately

Cloning remains disabled by default (`ENABLE_VOICE_CLONING=false`). To enable it, configure
`ELEVENLABS_API_KEY` on the backend and set `ENABLE_VOICE_CLONING=true`. The UI only offers
creation when capability discovery confirms an active ElevenLabs subscription with Instant
Voice Cloning and an available voice slot. Failure to check availability hides creation.
Existing owned voices remain visible and usable when creation is disabled.

The server credential belongs to one ElevenLabs account/workspace. Voice slots and charges
are shared there. GAIA stores `userId`, provider and `externalVoiceId` on each voice record;
other GAIA users cannot list, synthesize with, or delete that user's voices. Ownership is
implicit owner-only access, not a new sharing/permission-level system. The ElevenLabs account
administrator still controls the provider workspace. Provider labels do not grant GAIA access.

There is no account linking/BYOK workflow or per-user billing/quota system in this change.
Operators of public multi-user services should provision suitable limits/access before
turning cloning on. Do not expose unrestricted cloning just because a provider key exists.

## Create and use a voice

Use your own voice or a recording you have the speaker's permission to clone. The dialog
requires this confirmation. Upload a sample or record with the microphone. A clear,
single-speaker sample of roughly 1–2 minutes without music works well. Recordings stop at
two minutes; the UI accepts one sample up to 10 MiB. The API accepts up to three samples,
10 MiB each. Samples go to ElevenLabs; GAIA does not save the uploaded samples to its media library.

The browser's real recording format is preserved, including WebM/Opus or MP4; it is never
relabeled as WAV. Microphone tracks and preview URLs are released when recording/dialogs end.
After confirmed creation, GAIA saves the owner mapping, selects the voice for read-aloud and
refreshes voice discovery. A failed refresh never automatically repeats creation.

ElevenLabs may require verification before a new clone can speak. GAIA retains that response
in metadata and reports it after creation; the server administrator must handle provider
verification. This is Instant Voice Cloning, not the separate Professional Voice Cloning workflow.

Deleting a voice removes it at the provider before deleting its GAIA record. Other-user and
missing IDs both return 404. Existing generated audio remains unchanged. A previously deleted
provider voice can be removed from GAIA without requiring cloning to be enabled.

## HTTP and SDK compatibility

Existing `GET /api/v1/voices`, `POST /api/v1/voices/clone` and TTS endpoints remain. Their
`/api/v1/audio/voices` aliases remain available. The existing SDK `cloneVoice` method still
returns `Promise<void>`; new `createVoice` returns the saved voice identity.

Added authenticated operations:

- `GET /api/v1/voices/cloning`: `{ available, provider, reason? }`.
- `GET /api/v1/voices/mine`: `{ voices }`, scoped to the authenticated user.
- `DELETE /api/v1/voices/{id}`: owner-authorized deletion, 204 without a body.

The clone endpoint now rejects empty/oversized uploads, invalid labels and duplicate existing
names before provider creation. Names are trimmed; descriptions are limited to 1,000 characters.
Clients should supply unique names and must not automatically retry a failed or timed-out clone.
Creation uses the current ElevenLabs `voices.ivc.create` (`POST /v1/voices/add`) with no retries.
An uncertain provider outcome requires administrator reconciliation; no unconfirmed voice ID
is invented. A confirmed creation is compensated if saving its GAIA record fails.

The additive `voice_name_reservations` migration prevents simultaneous requests for the same
owner/name from both contacting the provider. It does not rename or remove existing voices,
including historic duplicates, and does not limit unrelated names or other users. A competing
request receives HTTP 409. Reservations are released after completion; they do not expire
automatically because a crashed request may have created a paid voice. If a crash or failed
cleanup leaves a reservation, an administrator must confirm that request has stopped and
reconcile any provider voice before removing that reservation by its ID. No paid call is retried
automatically. Custom voice repository/DAO adapters must implement the atomic reservation and
owner-token release methods before offering cloning.

Existing saved preferences and voice records remain unchanged. Personal voice metadata is
normalized across SQLite/PostgreSQL reads. Standard/provider voices and TTS model defaults
are unchanged. Cloning capability discovery fails closed on older servers.

See [ElevenLabs Instant Voice Cloning](https://elevenlabs.io/docs/api-reference/voices/ivc/create)
and [backend voice access guidance](https://elevenlabs.io/docs/eleven-api/guides/how-to/best-practices/security).
