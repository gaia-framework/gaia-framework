import { MediaProcessing, type Part } from '@google/genai';
import type { GoogleModelProfile } from '../GoogleConfig.js';

export function videoProcessingOptions(profile: GoogleModelProfile): Pick<Part, 'mediaProcessing'> {
  // Helium chooses static or agentic processing per clip when the field is absent.
  if (profile.automaticVideoProcessing) return {};

  return { mediaProcessing: profile.info.supportsAgenticVideo ? MediaProcessing.AGENTIC : MediaProcessing.STATIC };
}
