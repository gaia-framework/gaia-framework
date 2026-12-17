// Check the downloaded ISO BMFF container without decoding a large video or requiring ffprobe.
function boxes(bytes: Buffer) {
  const children: Array<{ type: string; data: Buffer }> = [];
  let offset = 0;

  while (offset < bytes.length) {
    const remaining = bytes.length - offset;
    if (remaining < 8 || children.length >= 4096) return [];

    // A size of one introduces an extended length. Zero means through the end of the file.
    const size = bytes.readUInt32BE(offset);
    const header = size === 1 ? 16 : 8;
    if (header > remaining) return [];

    const length = size === 1 ? Number(bytes.readBigUInt64BE(offset + 8)) : size || remaining;
    if (length < header || length > remaining) return [];

    children.push({
      type: bytes.toString('latin1', offset + 4, offset + 8),
      data: bytes.subarray(offset + header, offset + length),
    });
    offset += length;
  }

  return children;
}

function isVideoTrack(track: Buffer) {
  const media = boxes(track).find(box => box.type === 'mdia');
  if (!media) return false;

  // In hdlr the handler type follows the version, flags, and pre-defined field.
  const handler = boxes(media.data).find(box => box.type === 'hdlr');
  return handler?.data.toString('latin1', 8, 12) === 'vide';
}

export function hasCompleteMetaVideo(bytes: Buffer): boolean {
  const root = boxes(bytes);
  const movie = root.find(box => box.type === 'moov');

  return root[0]?.type === 'ftyp' && root[0].data.length >= 8
    && root.some(box => box.type === 'mdat' && box.data.length > 0)
    && !!movie && boxes(movie.data).some(box => box.type === 'trak' && isVideoTrack(box.data));
}
