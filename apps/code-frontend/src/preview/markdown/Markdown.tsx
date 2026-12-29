import { scrollRegion, useScrollRegion } from '@gaia-framework/code-preview-client/react';
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Fragment, jsx, jsxs } from 'react/jsx-runtime';
import type { Root, Element } from 'hast';
import { toJsxRuntime, type Components } from 'hast-util-to-jsx-runtime';
import { FiArrowUpRight } from 'react-icons/fi';
import { CopyText } from '../CopyText';
import type { FileLink } from '../FileDocument';
import { destination } from '../links';
import { usePreview } from '../usePreview';

const worker = () => new Worker(new URL('./markdown.worker.ts', import.meta.url), { type: 'module' });

function jump(container: HTMLDivElement, fragment: string) {
  const heading = CSS.escape(fragment.toLowerCase());
  const anchor = CSS.escape(fragment);
  const match = container.querySelector<HTMLElement>(`[data-heading="${heading}"], [id="${anchor}"]`);
  if (!match) return false;
  container.scrollTop += match.getBoundingClientRect().top - container.getBoundingClientRect().top - 12;
  match.setAttribute('tabindex', '-1');
  match.focus({ preventScroll: true });
  return true;
}

function CodeBlock({ node, children }: { node?: Element; children?: ReactNode }) {
  const code = node?.children[0];
  const content = code?.type === 'element' ? code.children[0] : undefined;
  const classes = code?.type === 'element' ? code.properties.className : undefined;
  const language = Array.isArray(classes) ? String(classes[0]).replace(/^language-/, '') : '';
  return (
    <div className="markdown-code">
      <div className="code-caption">
        <span>{language || 'Code'}</span>
        {content?.type === 'text' && <CopyText label="Copy code" text={content.value} />}
      </div>
      <pre role="group" ref={scrollRegion} aria-label="Code example">
        {children}
      </pre>
    </div>
  );
}

// Links and images remain inert until a user chooses an approved destination.
function elements(path: string, navigate: FileLink): Partial<Components> {
  return {
    input: ({ checked }) => (
      <input
        aria-label={checked ? 'Completed task' : 'Pending task'}
        type="checkbox"
        disabled
        checked={!!checked}
      />
    ),
    a: ({ href, children, ...props }) => {
      const target = destination(path, href);
      if (!target) return <span>{children}</span>;
      if (target.kind === 'external') {
        return (
          <a href={target.url} title={target.url} target="_blank" rel="noopener noreferrer nofollow">
            {children}
            <FiArrowUpRight aria-hidden="true" />
          </a>
        );
      }
      return (
        <button
          id={props.id}
          aria-label={props['aria-label']}
          className="document-link"
          title={href}
          onClick={() => navigate(target.path, target.fragment)}
        >
          {children}
        </button>
      );
    },
    img: ({ alt }) => <span className="image-label">Image · {alt || 'Preview unavailable'}</span>,
    table: ({ children }) => (
      <div className="markdown-table" role="group" ref={scrollRegion} aria-label="Markdown table">
        <table>{children}</table>
      </div>
    ),
    pre: CodeBlock,
  };
}

type BlockProps = { tree: Root; components: Partial<Components> };

const Block = memo(function Block({ tree, components }: BlockProps) {
  return toJsxRuntime(tree, { Fragment, jsx, jsxs, passNode: true, components });
});

type Props = {
  path: string;
  text: string;
  open: FileLink;
  fragment?: string;
  onNavigated: () => void;
  position: { top: number };
};

export default function Markdown({ path, text, open, fragment, position, onNavigated }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const attachRoot = useScrollRegion(root);
  const positioned = useRef(false);
  const latest = useRef(open);
  useLayoutEffect(() => {
    latest.current = open;
  }, [open]);
  const [target, setTarget] = useState(fragment);
  const [missing, warn] = useState(false);
  const navigate = useCallback<FileLink>(
    (file, section) => {
      if (file !== path) {
        latest.current(file, section);
        return;
      }
      if (!section) {
        warn(false);
        root.current?.scrollTo(0, 0);
        return;
      }
      setTarget(section);
    },
    [path],
  );

  const tree = usePreview<Root>(worker, text);
  const components = useMemo(() => elements(path, navigate), [path, navigate]);
  // Keep the controls responsive while a long document mounts. Previously
  // displayed blocks stay mounted and do not reparse on workbench updates.
  const blocks = useMemo(() => {
    const parts: Root[] = [];
    if (tree) {
      for (let i = 0; i < tree.children.length; i += 100) {
        parts.push({ type: 'root', children: tree.children.slice(i, i + 100) });
      }
    }
    return parts;
  }, [tree]);
  const [count, reveal] = useState(1);
  const complete = count >= blocks.length;
  useLayoutEffect(() => {
    if (complete) return;
    const frame = requestAnimationFrame(() => reveal((n) => n + 1));
    return () => cancelAnimationFrame(frame);
  }, [count, complete]);
  useLayoutEffect(() => {
    const container = root.current;
    if (!container || !tree || !complete) return;
    if (target) {
      warn(!jump(container, target));
      setTarget(undefined);
      if (fragment) onNavigated();
    } else if (!positioned.current) {
      container.scrollTop = position.top;
    }
    positioned.current = true;
  }, [tree, target, position, complete, fragment, onNavigated]);

  if (tree === null) return <p role="status">Preview unavailable. Open Source to read this document.</p>;
  return (
    <>
      {missing && (
        <small className="section-notice" role="status">
          Section unavailable in this preview.
        </small>
      )}
      <div
        ref={attachRoot}
        className="markdown-page"
        role="region"
        aria-label={'Markdown preview · ' + path}
        aria-busy={!tree || !complete}
        onScroll={(event) => {
          position.top = event.currentTarget.scrollTop;
        }}
      >
        {/\.mdx$/i.test(path) && (
          <small className="markdown-note">
            Static Markdown preview. Open Source to see the MDX components and expressions.
          </small>
        )}
        {blocks.slice(0, count).map((part, i) => (
          <Block key={i} tree={part} components={components} />
        ))}
        {(!tree || !complete) && <small role="status">Rendering Markdown…</small>}
        {tree && !tree.children.length && <p>The document is empty.</p>}
      </div>
    </>
  );
}
