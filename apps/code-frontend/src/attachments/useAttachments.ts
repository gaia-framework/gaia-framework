import { useCallback, useEffect, useRef, useState, type ClipboardEvent } from 'react';
import type { CodeCapabilities, CodeClient } from '@gaia-framework/code-preview-client';
import { accept, addFiles, upload, type DraftAttachment } from './transfer';

export function useAttachments(api: CodeClient, caps: CodeCapabilities | null | undefined, model: string) {
  const [files, setFiles] = useState<DraftAttachment[]>([]);
  const [notice, setNotice] = useState('');
  const [percent, setPercent] = useState<number>();
  const request = useRef<AbortController | undefined>(undefined);
  const kinds = caps?.mediaInputs?.[model] ?? [];
  const unsupported = files.some((item) => !kinds.includes(item.kind));
  const available = Object.values(caps?.mediaInputs ?? {}).some((list) => list.length);

  const reset = useCallback(() => {
    request.current?.abort();
    setFiles([]);
    setNotice('');
    setPercent(undefined);
  }, []);

  useEffect(() => () => request.current?.abort(), []);

  function add(incoming: FileList) {
    try {
      setFiles(addFiles(files, Array.from(incoming)));
      setNotice('');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Choose another file.');
    }
  }

  function paste(event: ClipboardEvent) {
    if (!event.clipboardData.files.length) return;
    event.preventDefault();
    if (!available) {
      setNotice('Attachments are unavailable on this server.');
      return;
    }
    add(event.clipboardData.files);
  }

  async function send() {
    if (!files.length) return;
    if (unsupported) throw new Error('Select a compatible model or remove the attachments.');
    const controller = new AbortController();
    request.current = controller;
    setPercent(0);
    try {
      await upload(api, files, controller.signal, setPercent);
    } catch (error) {
      if (controller.signal.aborted)
        throw new Error('Upload canceled. Your attachments are still in the draft.', { cause: error });
      throw error;
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        setPercent(undefined);
      }
    }
  }

  return {
    files,
    percent,
    available,
    unsupported,
    add,
    paste,
    reset,
    send,
    restore: setFiles,
    accept: accept(kinds.length ? kinds : ['image', 'video', 'audio']),
    cancel: () => request.current?.abort(),
    remove: (id: string) => setFiles((current) => current.filter((item) => item.info.id !== id)),
    dismiss: () => setNotice(''),
    notice: unsupported ? 'Select a model that supports these files or remove them.' : notice,
  };
}
