import { splitH264NalUnits } from 'werift';

export interface CameraAccessUnit {
  data: Uint8Array;
  sequence: number;
  timestampMs: number;
}

/** No decoder or transcoder runs on untrusted camera bitstreams. Only forward
 * bounded, in-order Annex B pictures compatible with the negotiated baseline track. */
export class CameraStream {
  private previous?: { sequence: number; timestampMs: number };
  private clockMs = 0;

  reset(): void {
    this.previous = undefined;
  }

  stillTimestamp(now = performance.now()): number {
    this.reset();
    this.clockMs = Math.max(this.clockMs + 1, now);
    return Math.round(this.clockMs * 90) >>> 0;
  }

  accept({ data, sequence, timestampMs }: CameraAccessUnit, now = performance.now()) {
    if (!data.byteLength || data.byteLength > 128 * 1024 || !Number.isSafeInteger(timestampMs)
      || timestampMs < 0 || !Number.isSafeInteger(sequence) || sequence < 0)
      return;

    const encoded = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const picture = pictureType(encoded);
    if (!picture) return;

    const last = this.previous;
    const elapsed = last ? timestampMs - last.timestampMs : 0;
    const consecutive = last && last.sequence + 1 === sequence && elapsed > 0 && elapsed <= 1000;
    if (!consecutive && picture !== 'key') return;

    // Preserve capture cadence across network jitter. A fresh camera or a
    // clock jump starts at local time, never at a client-selected RTP epoch.
    const next = consecutive ? this.clockMs + elapsed : now;
    this.clockMs = Math.max(this.clockMs + 1, Math.abs(next - now) < 250 ? next : now);
    this.previous = { sequence, timestampMs };

    return { encoded, timestamp: Math.round(this.clockMs * 90) >>> 0 };
  }
}

function pictureType(encoded: Buffer) {
  if (encoded[0] !== 0 || encoded[1] !== 0
    || !(encoded[2] === 1 || (encoded[2] === 0 && encoded[3] === 1))) return;

  const units = splitH264NalUnits(encoded, 4, 'annexb');
  if (units.length > 64) return;

  let sps = false;
  let pps = false;
  let picture: 'key' | 'delta' | undefined;

  for (const unit of units) {
    if (unit.length < 2 || unit[0] & 0x80) return;

    switch (unit[0] & 31) {
      case 7: // Baseline or constrained baseline through level 3.1
        if (picture || unit.length < 5 || unit[1] !== 66 || unit[3] > 31) return;
        sps = true;
        break;
      case 8:
        if (picture || !sps) return;
        pps = true;
        break;
      case 5:
        if (!pps || picture === 'delta') return;
        picture = 'key';
        break;
      case 1:
        if (sps || picture === 'key') return;
        picture = 'delta';
        break;
      case 6: // supplemental information
      case 9: // access unit delimiter
      case 12: // filler
        break;
      default:
        return;
    }
  }

  return picture;
}
