// Chrome 116+ accepts a Promise here. The pinned Chrome declarations only
// expose the callback overload. Remove this augmentation when they catch up.
declare namespace chrome.tabCapture {
  function getMediaStreamId(options: GetMediaStreamOptions): Promise<string>;
}
