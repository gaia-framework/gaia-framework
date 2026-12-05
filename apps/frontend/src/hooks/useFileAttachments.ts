import type { ChangeEvent, ClipboardEvent } from 'react';
import { toast } from 'react-toastify';
import type { DraftEntry } from '../contexts/ComposerDrafts';
import { convertFileToBase64 } from '../utils/fileUtils';

const LIMIT = 5;
const MAX_BYTES = 25 * 1024 * 1024;

export function useFileAttachments(entry: DraftEntry) {
  async function append(files: File[]) {
    const supported = files.filter(file => file.type.startsWith('image/') || file.type === 'video/mp4');
    if (supported.length !== files.length) toast.error('Choose an image or an MP4 video.');

    const valid = supported.filter(file => file.size <= MAX_BYTES);
    if (valid.length !== supported.length) toast.error('Each attachment must be 25 MB or smaller.');
    const { files: selected, reading } = entry.get();
    const available = LIMIT - selected.length - reading;
    if (valid.length > available) {
      toast.error(`You can attach ${available} more attachment${available === 1 ? '' : 's'} (5 total).`);
      return;
    }
    if (!valid.length) return;
    entry.update({ reading: reading + valid.length });
    const results = await Promise.allSettled(valid.map(convertFileToBase64));
    const decoded = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
    if (decoded.length !== valid.length) toast.error('An attachment could not be read. Please select it again.');
    entry.update({ files: [...entry.get().files, ...decoded], reading: entry.get().reading - valid.length });
  }

  return {
    handleAttachment: (event: ChangeEvent<HTMLInputElement>) => append(Array.from(event.target.files ?? [])),
    handlePaste: (event: ClipboardEvent<HTMLTextAreaElement>) => append(Array.from(event.clipboardData.items)
      .filter(item => item.type.startsWith('image/') || item.type === 'video/mp4')
      .map(item => item.getAsFile()).filter((file): file is File => file !== null)),
    removeFile: (index: number) => entry.update({ files: entry.get().files.filter((_, i) => i !== index) }),
  };
}
