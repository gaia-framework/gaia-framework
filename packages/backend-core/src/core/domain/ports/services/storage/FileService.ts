export interface FileService {
  downloadImageAsBase64(url: string): Promise<string>;
}
