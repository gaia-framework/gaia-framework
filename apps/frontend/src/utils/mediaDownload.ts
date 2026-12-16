/** Ask GAIA to deliver the file as an attachment, including across API origins. */
export function createMediaDownloadUrl(signedUrl: string): string {
  const url = new URL(signedUrl, window.location.origin);
  url.searchParams.set('download', '1');
  return url.toString();
}
