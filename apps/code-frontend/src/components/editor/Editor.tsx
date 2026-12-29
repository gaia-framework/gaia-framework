import { useEffect, useLayoutEffect, useRef } from 'react';
import type { DocumentPosition } from './Buffers';
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  drawSelection,
} from '@codemirror/view';
import { Compartment, EditorState } from '@codemirror/state';
import { history, historyKeymap, defaultKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, foldGutter, syntaxHighlighting, HighlightStyle } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { yaml } from '@codemirror/lang-yaml';

const highlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword], color: 'var(--syntax)' },
  { tag: [tags.string, tags.attributeValue], color: 'var(--green)' },
  { tag: [tags.typeName, tags.number, tags.bool, tags.function(tags.variableName)], color: 'var(--accent)' },
  { tag: tags.comment, color: 'var(--hint)', fontStyle: 'italic' },
  { tag: tags.invalid, textDecoration: 'underline wavy var(--red)' },
]);

function language(path: string) {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  if (/^[mc]?[jt]sx?$/.test(ext))
    return javascript({ jsx: ext.endsWith('x'), typescript: ext.includes('ts') });
  if (ext === 'json') return json();
  if (ext === 'css') return css();
  if (ext === 'html') return html();
  if (['yml', 'yaml'].includes(ext)) return yaml();
}

type Props = {
  path: string;
  text: string;
  position?: DocumentPosition;
  editable: boolean;
  change: (v: string) => void;
  save: () => void;
};

export default function Editor(props: Readonly<Props>) {
  const root = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>(undefined);
  const latest = useRef(props);
  const mode = useRef(new Compartment());
  const currentText = useRef(props.text);
  latest.current = props;
  const { path, editable, text, position } = props;
  useLayoutEffect(() => {
    const initial = latest.current;
    currentText.current = initial.text;
    const editor = new EditorView({
      parent: root.current!,
      doc: initial.text,
      extensions: [
        EditorState.lineSeparator.of(initial.text.includes('\r\n') ? '\r\n' : '\n'),
        mode.current.of(EditorState.readOnly.of(!initial.editable)),
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        foldGutter(),
        drawSelection(),
        bracketMatching(),
        history(),
        language(path) ?? [],
        syntaxHighlighting(highlight),
        EditorView.contentAttributes.of({ 'aria-label': 'File content', spellcheck: 'false' }),
        keymap.of([
          {
            key: 'Mod-s',
            run: () => {
              if (latest.current.editable) latest.current.save();
              return true;
            },
          },
          ...defaultKeymap,
          ...historyKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return;
          const value = update.state.sliceDoc();
          if (currentText.current === value) return;
          currentText.current = value;
          latest.current.change(value);
        }),
      ],
    });
    editor.scrollDOM.tabIndex = 0;
    editor.scrollDOM.setAttribute('role', 'region');
    editor.scrollDOM.setAttribute('aria-label', 'Source for ' + path);
    view.current = editor;
    const saved = position?.source;
    if (saved) {
      const limit = editor.state.doc.length;
      editor.dispatch({
        selection: { anchor: Math.min(saved.anchor, limit), head: Math.min(saved.head, limit) },
      });
      editor.scrollDOM.scrollTo(saved.left, saved.top);
    }
    return () => {
      // Store plain offsets only. Keeping EditorState would retain undo history,
      // syntax trees and callbacks for every file visited in this task.
      if (position) {
        const { anchor, head } = editor.state.selection.main;
        position.source = {
          anchor,
          head,
          top: editor.scrollDOM.scrollTop,
          left: editor.scrollDOM.scrollLeft,
        };
      }
      view.current = undefined;
      editor.destroy();
    };
  }, [path, position]);
  useEffect(() => {
    const editor = view.current;
    if (editor?.state.readOnly === editable)
      editor.dispatch({ effects: mode.current.reconfigure(EditorState.readOnly.of(!editable)) });
  }, [editable]);
  useEffect(() => {
    const editor = view.current;
    if (editor && currentText.current !== text) {
      currentText.current = text;
      editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: text } });
    }
  }, [text]);
  return <div ref={root} className="editor" />;
}
