export interface VoiceCloneFile {
  /** The original file name as uploaded by the user */
  originalname: string;
  /** The file contents as a Buffer */
  buffer: Buffer;
  /** The MIME type of the file */
  mimetype: string;
  /** The size of the file in bytes */
  size: number;
}