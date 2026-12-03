import assert from "node:assert/strict";

const originalSigintListeners = process.listenerCount("SIGINT");
const originalSigtermListeners = process.listenerCount("SIGTERM");

const entrypoint = new URL("../../dist/index.js", import.meta.url);
await import(entrypoint.href);

assert.ok(process.listenerCount("SIGINT") > originalSigintListeners, "Missing SIGINT shutdown handler");
assert.ok(process.listenerCount("SIGTERM") > originalSigtermListeners, "Missing SIGTERM shutdown handler");
console.log("Starter ready with managed shutdown handlers.");

// Exercise the handler on Windows too, where child.kill() terminates the process
// rather than delivering a POSIX signal to JavaScript listeners.
process.emit("SIGTERM");
