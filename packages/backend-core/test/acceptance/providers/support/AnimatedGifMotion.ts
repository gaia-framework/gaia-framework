/** True when any decoded frame after the first differs. A later change still counts. */
export function animatedGifFramesDiffer(frames: Uint8Array, frameBytes: number, pages: number): boolean {
  if (!Number.isInteger(pages) || pages < 2 || !Number.isInteger(frameBytes) || frameBytes < 1) {
    return false;
  }

  const requiredBytes = frameBytes * pages;

  if (frames.length < requiredBytes) {
    return false;
  }

  const first = frames.subarray(0, frameBytes);

  for (let page = 1; page < pages; page += 1) {
    const start = page * frameBytes;
    const frame = frames.subarray(start, start + frameBytes);

    if (!bytesEqual(first, frame)) {
      return true;
    }
  }

  return false;
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) {
    return false;
  }

  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }

  return true;
}
