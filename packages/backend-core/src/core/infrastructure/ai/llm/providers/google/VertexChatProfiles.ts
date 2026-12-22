import type { GoogleModelProfile } from './GoogleConfig.js';
import { googleModelProfiles } from './GoogleConfig.js';

const multiRegion = ['global', 'us', 'eu'];

// Vertex publishes its own capability matrix, independently of AI Studio.
const agenticVideo = new Set([
  'gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-helium',
  'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite',
]);

// Google publisher model cards list availability separately for each endpoint.
const locations: Readonly<Record<string, readonly string[]>> = {
  'gemini-3.8-flash': [...multiRegion, 'northamerica-northeast1', 'asia-northeast1'],
  'gemini-3.7-flash': multiRegion,
  'gemini-3.6-flash': multiRegion,
  'gemini-3.5-flash': [
    ...multiRegion,
    'northamerica-northeast1',
    'europe-west2',
    'europe-west3',
    'asia-northeast1',
    'asia-south1',
    'asia-southeast1',
    'australia-southeast1'
  ],
  'gemini-3.5-flash-lite': [...multiRegion, 'asia-south1'],
  'gemini-3.1-flash-lite': multiRegion,
  'gemini-3.1-pro-preview': ['global'],
  'gemini-3-flash-preview': ['global'],
  'gemini-4-carbon': multiRegion,
  'gemini-4-hydrogen': multiRegion,
  'gemini-4-neon': multiRegion,
  'gemini-helium': ['global', 'us'],
  'gemini-3.1-flash-lite-image': ['global'],
  'gemini-3.1-flash-image': multiRegion,
  'gemini-nano-banana-2.1': ['global'],
  'gemini-nano-banana-3': ['global'],
  'gemini-3-pro-image': ['global'],
};

export function vertexChatProfiles(location: string): GoogleModelProfile[] {
  return googleModelProfiles
    .filter(profile => locations[profile.info.providerModel]?.includes(location))
    .map(profile => ({
      ...profile,
      info: {
        ...profile.info,
        id: `vertex/${profile.info.providerModel}`,
        provider: 'Vertex AI',
        supportsAgenticVideo: agenticVideo.has(profile.info.providerModel) || undefined,
      },
    }));
}

export function supportsVertexStructuredOutput(model: string): boolean {
  const nativeId = model.slice('vertex/'.length);

  return !!locations[nativeId] && googleModelProfiles.some(
    profile => profile.kind === 'text' && profile.info.providerModel === nativeId
  );
}
