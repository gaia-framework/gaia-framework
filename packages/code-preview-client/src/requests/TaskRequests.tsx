import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { CodeClient, CodeSummary } from '../CodeClient';
import { ApprovalCard } from './ApprovalCard';
import { QuestionCard } from '../questions/QuestionCard';

type Props = {
  api: CodeClient;
  id: string;
  approval?: CodeSummary['approval'];
  question?: CodeSummary['question'];
  refresh: () => void;
  icon?: ReactNode;
  callMount?: (node: HTMLDivElement | null) => void;
};

// A clarification group and a separate permission request can coexist.
// Keep both mounted so a permission request never discards an unsent reply.
export function TaskRequests({ api, id, approval, question, refresh, icon, callMount }: Readonly<Props>) {
  const [selected, setSelected] = useState<{ approval: string; question: string }>();
  const focusSwitch = useRef(false);
  const switchButton = useRef<HTMLButtonElement>(null);
  const showQuestion =
    !approval || (selected?.approval === approval.id && selected.question === question?.id);

  useLayoutEffect(() => {
    if (focusSwitch.current) switchButton.current?.focus({ preventScroll: true });
    focusSwitch.current = false;
  }, [showQuestion]);

  const toggle = approval && question && (
    <button
      type="button"
      className="request-switch"
      ref={switchButton}
      onClick={() => {
        focusSwitch.current = true;
        setSelected(showQuestion ? undefined : { approval: approval.id, question: question.id });
      }}
    >
      {showQuestion ? 'View approval' : 'View question'}
    </button>
  );

  return (
    <>
      {approval && (
        <ApprovalCard
          key={'approval:' + approval.id}
          api={api}
          id={id}
          approval={approval}
          refresh={refresh}
          hidden={showQuestion}
          alternate={!showQuestion && toggle}
        />
      )}
      {question && (
        <QuestionCard
          key={'question:' + question.id}
          api={api}
          id={id}
          icon={icon}
          question={question}
          callMount={callMount}
          refresh={refresh}
          hidden={!showQuestion}
          alternate={showQuestion && toggle}
        />
      )}
    </>
  );
}
