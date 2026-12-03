export interface CloneVoiceParams {
  name: string;
  description: string;
  file: File;
  labels?: string;
  provider?: string;
}

/** Omit the name to let the server assign one. Supply one to three audio samples. */
export type CreateVoiceParams = Omit<CloneVoiceParams, 'name' | 'file'> & {
  name?: string;
} & ({ file: File; files?: never } | { files: readonly File[]; file?: never });
