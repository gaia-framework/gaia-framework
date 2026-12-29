import { useContext, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from 'react-bootstrap';
import type { WorkflowCapabilities, WorkflowVersion } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { ConversationContext } from '../../contexts/ConversationContext';
import { Field } from './WorkflowFields';
import { runtimeAcceptsWork, WorkflowRuntimeField } from './WorkflowRuntimeField';
import type { WorkflowAction } from './useWorkflowAction';

export default function WorkflowLaunchForm({
  id,
  projectId,
  version,
  setVersion,
  versions,
  caps,
  busy,
  act,
}: Readonly<{
  id: string;
  projectId: string | null;
  version: number;
  setVersion: (version: number) => void;
  versions: WorkflowVersion[];
  caps: WorkflowCapabilities;
  busy: boolean;
  act: WorkflowAction;
}>) {
  const { workflowsService: api } = useServices();
  const navigate = useNavigate();
  const [input, setInput] = useState('{}');
  const [profile, setProfile] = useState('');
  const [conversation, setConversation] = useState('');
  const conversations = (useContext(ConversationContext)?.conversations ?? []).filter(
    (item) => (item.projectId ?? null) === projectId,
  );
  const available = runtimeAcceptsWork(caps, profile);
  return (
    <form
      className="wf-panel wf-launch"
      onSubmit={(e) => {
        e.preventDefault();
        void act('start:' + JSON.stringify([version, input, profile, conversation]), async (key) => {
          let parsed;
          try {
            parsed = JSON.parse(input);
          } catch {
            throw new Error('Enter valid JSON for execution input.');
          }
          const run = await api.start(
            id,
            {
              version,
              input: parsed,
              ...(profile && { runtimeProfile: profile }),
              ...(conversation.trim() && { conversationId: conversation.trim() }),
            },
            key,
          );
          navigate('/workflow-executions/' + encodeURIComponent(run.id));
        });
      }}
    >
      <h3>Start execution</h3>
      <div className="wf-row">
        <Field label="Version">
          <select value={version} onChange={(e) => setVersion(Number(e.target.value))}>
            {versions.map((v) => (
              <option key={v.version} value={v.version}>
                {v.version}
              </option>
            ))}
          </select>
        </Field>
        <WorkflowRuntimeField caps={caps} value={profile} change={setProfile} />
        <Field label="Conversation (optional)">
          <select value={conversation} onChange={(e) => setConversation(e.target.value)}>
            <option value="">No conversation</option>
            {conversations.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title || 'Untitled conversation'}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label="Execution input (JSON)">
        <textarea rows={3} className="wf-code" value={input} onChange={(e) => setInput(e.target.value)} />
      </Field>
      {!available && <p role="status">This runtime is unavailable for new executions.</p>}
      <Button disabled={busy || !available} type="submit">
        Start execution
      </Button>
    </form>
  );
}
