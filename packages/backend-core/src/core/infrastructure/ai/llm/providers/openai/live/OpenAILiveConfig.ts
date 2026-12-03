export const OPENAI_LIVE_MODEL = 'gpt-live-1.1';

// Built-in IDs from the Live API. The SDK also accepts string IDs beyond its generated voice union.
export const OPENAI_LIVE_VOICES = [
  'alloy',
  'ash',
  'ballad',
  'beacon',
  'bossa',
  'brise',
  'calandria',
  'cedar',
  'cinder',
  'compas',
  'coral',
  'delta',
  'destello',
  'echo',
  'flitz',
  'gleam',
  'halo',
  'harema',
  'hornero',
  'juni',
  'luciernaga',
  'marin',
  'meridian',
  'nira',
  'noeul',
  'nuri',
  'pearl',
  'quartz',
  'ripple',
  'sage',
  'shida',
  'shimmer',
  'sillage',
  'stone',
  'tempo',
  'verse',
  'vesper',
  'willow',
] as const;

type LiveVoice = typeof OPENAI_LIVE_VOICES[number];

const voiceLabels: Partial<Record<LiveVoice, string>> = {
  compas: 'Compás',
  luciernaga: 'Luciérnaga',
};

export function liveVoiceDisplayName(id: LiveVoice): string {
  return voiceLabels[id] ?? id.charAt(0).toUpperCase() + id.slice(1);
}
