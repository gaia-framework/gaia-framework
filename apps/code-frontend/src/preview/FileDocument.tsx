import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { CodeClient, CodeSession, Patch } from '@gaia-framework/code-preview-client';
import {
  FiBookOpen,
  FiCode,
  FiFileText,
  FiFolder,
  FiGitMerge,
  FiMoreHorizontal,
  FiSave,
  FiTrash2,
  FiColumns,
} from 'react-icons/fi';
import type { FileModel } from '../components/editor/Buffers';
import { previewKind, type FileMode } from './links';
import { CopyPath, CopyText } from './CopyText';
import './document.css';

const Markdown = lazy(() => import('./markdown/Markdown'));
const WebPage = lazy(() => import('./html/WebPage'));
const FileDiff = lazy(() => import('./FileDiff'));
const Editor = lazy(() => import('../components/editor/Editor'));

export type FileLink = (path: string, fragment?: string) => void;

type Props = {
  api: CodeClient;
  session: CodeSession;
  model: FileModel;
  patch?: Patch;
  ready: boolean;
  fragment?: string;
  onNavigated: () => void;
  open: FileLink;
  save: () => void;
  merge?: () => void;
  requestDelete: () => void;
  debug?: () => void;
};

export function FileDocument({
  api,
  session,
  model,
  ready,
  patch,
  fragment,
  onNavigated,
  open,
  save,
  requestDelete,
  merge,
  debug,
}: Readonly<Props>) {
  const [menu, setMenu] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const { draft, text, changed, dirty, view, change } = model;
  useEffect(() => {
    if (!menu) return;
    const actions = trigger.current?.closest('fieldset');
    if (!actions) return;
    // Handle Escape from any focused action, including the copy fallback input.
    function dismiss(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setMenu(false);
      trigger.current?.focus();
    }
    actions.addEventListener('keydown', dismiss);
    return () => actions.removeEventListener('keydown', dismiss);
  }, [menu, draft?.path]);

  if (!draft) return null;
  const path = draft.path;
  const kind = previewKind(path);
  const mode = model.mode === 'preview' && !kind ? 'source' : model.mode;
  const canCompare = changed || !!patch;
  function control(value: FileMode, name: string, Icon: typeof FiCode) {
    return (
      <button title={name} aria-label={name} aria-pressed={mode === value} onClick={() => view(value)}>
        <Icon />
        <span>{name}</span>
      </button>
    );
  }
  return (
    <div className="document">
      <div className="document-tools">
        <button
          className="path"
          title={'Browse repository · ' + path}
          aria-label="Browse repository"
          disabled={!ready}
          onClick={() => model.select(undefined)}
        >
          <FiFolder />
          <span dir="rtl">
            <bdi>{path}</bdi>
          </span>
        </button>
        <fieldset aria-label="File view" className="document-views">
          {kind && control('preview', 'Preview', kind === 'markdown' ? FiBookOpen : FiFileText)}
          {control('source', 'Source', FiCode)}
          {(canCompare || mode === 'changes') && control('changes', 'Changes', FiColumns)}
        </fieldset>
        <CopyText text={text} label="Copy page" detail={kind === 'markdown' ? 'Markdown' : 'Source text'} />
        {(mode === 'source' || changed) && (
          <button
            className="document-save"
            title="Save"
            aria-label="Save"
            disabled={!ready || !changed}
            onClick={save}
          >
            <FiSave />
            <span>Save</span>
          </button>
        )}
        <fieldset
          key={path}
          className="file-more"
          aria-label="File actions"
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setMenu(false);
          }}
        >
          <button
            className="icon"
            title="File actions"
            aria-label="File actions"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
            ref={trigger}
          >
            <FiMoreHorizontal />
          </button>
          {menu && (
            <div className="file-actions">
              <CopyPath path={path} inMenu />
              {draft.revision !== 'new' && (
                <>
                  {merge && (
                    <button
                      disabled={!ready || dirty}
                      onClick={() => {
                        setMenu(false);
                        merge();
                      }}
                    >
                      <FiGitMerge />
                      Merge
                    </button>
                  )}
                  <button
                    disabled={!ready || dirty}
                    onClick={() => {
                      setMenu(false);
                      requestDelete();
                    }}
                  >
                    <FiTrash2 />
                    Delete…
                  </button>
                  {dirty && <small>Save or discard edits first.</small>}
                </>
              )}
            </div>
          )}
        </fieldset>
      </div>
      <Suspense fallback={<small><output>Opening file…</output></small>}>
        {mode === 'source' && (
          <Editor
            key={path}
            path={path}
            position={model.current?.position}
            text={text}
            editable={ready}
            change={change}
            save={() => {
              if (changed && ready) save();
            }}
          />
        )}
        {mode === 'changes' && (
          <FileDiff
            file={draft}
            text={text}
            patch={patch}
            changed={changed}
            truncated={!!session.review?.truncated}
          />
        )}
        {mode === 'preview' && kind === 'markdown' && model.current && (
          <Markdown
            path={path}
            text={text}
            open={open}
            fragment={fragment}
            onNavigated={onNavigated}
            position={model.current.position}
          />
        )}
        {mode === 'preview' && kind === 'html' && (
          <WebPage
            path={path}
            text={text}
            open={open}
            fragment={fragment}
            onNavigated={onNavigated}
            buffers={model.buffers}
            api={api}
            session={session.id}
            revision={session.review?.revision}
            ready={ready && !dirty}
            debug={debug}
          />
        )}
      </Suspense>
    </div>
  );
}
