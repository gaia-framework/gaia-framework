import React from 'react';
import Prism from 'prismjs';
import 'prismjs/themes/prism-tomorrow.css';

import 'prismjs/components/prism-csharp';
import 'prismjs/components/prism-regex'
import 'prismjs/components/prism-javascript';
import 'prismjs/components/prism-typescript';
import 'prismjs/components/prism-json';
import 'prismjs/components/prism-bash';
import 'prismjs/components/prism-markdown';
import 'prismjs/components/prism-xml-doc'
import 'prismjs/components/prism-python';
import 'prismjs/components/prism-css';
import 'prismjs/components/prism-java';
import 'prismjs/components/prism-c';
import 'prismjs/components/prism-cpp';
import 'prismjs/components/prism-go';
import 'prismjs/components/prism-rust';
import 'prismjs/components/prism-sql';
import 'prismjs/components/prism-javadoclike'
import 'prismjs/components/prism-javadoc'
import 'prismjs/components/prism-jsdoc'

import type { ComponentPropsWithoutRef } from 'react';

interface CodeBlockProps extends ComponentPropsWithoutRef<'code'> {
  node?: any;
}

const CodeBlock: React.FC<CodeBlockProps> = ({ className, children }) => {
  const isInline = !className;
  const match = /language-(\w+)/.exec(className || '');
  const language = match ? match[1] : '';

  const codeText = children?.toString() ?? '';
  const html = !isInline && language
    ? Prism.highlight(codeText, Prism.languages[language] || Prism.languages.plain, language)
    : '';

  const languageDisplayName = language || 'Plain Text';

  const [feedback, setFeedback] = React.useState<{ text: string; status: 'copied' | 'failed' }>();
  const latestAttempt = React.useRef(0);
  const visibleStatus = feedback?.text === codeText ? feedback.status : undefined;

  React.useEffect(() => {
    if (feedback?.status !== 'copied') return;

    const timer = setTimeout(() => setFeedback(undefined), 2000);
    return () => clearTimeout(timer);
  }, [feedback]);

  const copyCode = async () => {
    const attempt = ++latestAttempt.current;
    setFeedback(undefined);
    let status: 'copied' | 'failed';
    try {
      await navigator.clipboard.writeText(codeText);
      status = 'copied';
    } catch {
      status = 'failed';
    }

    if (attempt === latestAttempt.current) setFeedback({ text: codeText, status });
  };

  if (isInline) {
    return <code className="inline-code">{children}</code>;
  }

  return (
    <div className="code-block">
      <div className="code-block-header">
        <span className="code-block-language">{languageDisplayName}</span>
        <button
          type="button"
          className="copy-button-inside"
          onClick={() => void copyCode()}
        >
          {visibleStatus === 'copied' ? 'Copied!' : 'Copy'}
        </button>
        {visibleStatus === 'failed' && <output>Could not copy. Select the code and copy it manually.</output>}
      </div>
      <pre className={`language-${language}`}>
        <code
          className={`language-${language}`}
          dangerouslySetInnerHTML={{ __html: html }}
        />
      </pre>
    </div>
  );
};
export default CodeBlock;
