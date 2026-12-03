# GAIA Embedded Protocol

Embedded devices use device-key authenticated HTTP(S) check-ins. The firmware creates a session, then posts check-ins containing command results and queued events. The backend returns leased commands for explicit firmware actions.

The protocol is intentionally small: firmware executes only registered actions and returns compact success/error payloads.
