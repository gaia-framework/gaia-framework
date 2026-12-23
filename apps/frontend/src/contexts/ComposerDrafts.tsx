import type { DelegationSettings } from '@gaia-framework/browser-sdk';
import { createContext, useContext, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Base64File } from '../types';
import type { SelectedImageReference } from '../components/Chat/InputArea/ImageEditSelectionReceiver';

interface ComposerDraft {
  text: string;
  textRevision: number;
  files: Base64File[];
  images: SelectedImageReference[];
  reading: number;
  submitting: boolean;
  delegation: DelegationSettings;
  interactiveRequestScope?: string;
}

export class DraftEntry {
  private value: ComposerDraft = { text: '', textRevision: 0, files: [], images: [], reading: 0, submitting: false, delegation: { enabled: false } };
  private readonly listeners = new Set<() => void>();

  get = () => this.value;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  update(patch: Partial<Omit<ComposerDraft, 'textRevision'>>) {
    const textChanged = patch.text !== undefined && patch.text !== this.value.text;
    this.value = { ...this.value, ...patch, textRevision: this.value.textRevision + (textChanged ? 1 : 0) };
    this.listeners.forEach(listener => listener());
  }

  removeSubmitted(submitted: ComposerDraft) {
    const { text, files, images } = this.value;
    this.update({
      text: this.value.textRevision === submitted.textRevision ? '' : text,
      files: files.filter(file => !submitted.files.includes(file)),
      images: images.filter(image => !submitted.images.includes(image)),
      interactiveRequestScope: undefined,
    });
  }
}

class ComposerDrafts {
  private readonly entries = new Map<string, DraftEntry>();
  active = false;

  forKey(key: string) {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = new DraftEntry();
      this.entries.set(key, entry);
    }
    return entry;
  }
}

const Context = createContext<ComposerDrafts | null>(null);

/** Only a shell-owned draft can survive navigation to the new conversation. */
export function useSharedComposerDrafts() {
  return useContext(Context);
}

function useOwnedDraftStore() {
  const [store] = useState(() => new ComposerDrafts());
  useLayoutEffect(() => {
    store.active = true;
    return () => { store.active = false; };
  }, [store]);
  return store;
}

export function ComposerDraftProvider({ children }: Readonly<{ children: ReactNode }>) {
  const store = useOwnedDraftStore();
  return <Context.Provider value={store}>{children}</Context.Provider>;
}

export function useComposerDraft(key: string) {
  const provided = useContext(Context);
  const local = useOwnedDraftStore();
  const store = provided ?? local;
  const entry = store.forKey(key);
  return { store, entry, draft: useSyncExternalStore(entry.subscribe, entry.get) };
}
