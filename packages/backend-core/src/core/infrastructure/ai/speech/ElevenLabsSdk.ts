// The production build bundles this boundary so the SDK's large CommonJS graph
// does not synchronously load thousands of files on the first speech request.
export { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
