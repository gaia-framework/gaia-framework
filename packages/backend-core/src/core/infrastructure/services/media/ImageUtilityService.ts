/**
 * Interface representing a service for handling image operations.
 */
export interface ImageUtilityService {
  /**
   * Retrieves base64-encoded images from an array of URLs.
   * 
   * @param urls - An array of image URLs.
   * @returns A promise that resolves to an array of base64-encoded image strings.
   */
  getImageBase64FromUrls(urls: string[]): Promise<string[]>;

  /**
   * Retrieves a base64-encoded image from a single URL.
   * 
   * @param url - The URL of the image.
   * @returns A promise that resolves to a base64-encoded image string.
   */
  getImageBase64FromUrl(url: string): Promise<string>;
}