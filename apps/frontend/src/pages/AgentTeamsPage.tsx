import { useState, useRef, useId } from 'react';
import { Button, Form } from 'react-bootstrap';
import { useConversation } from '../hooks/useConversation';
import useModels from '../hooks/useModels';
import GroupsOutlinedIcon from '@mui/icons-material/GroupsOutlined';
import type { DelegationSettings, TeamPreset } from '@gaia-framework/browser-sdk';
import WorkspacePageHeader from '../components/Layout/WorkspacePageHeader';
import { useTheme } from '../hooks/useTheme';
import { TeamSettings } from '../components/Chat/Subagents/TeamSettings';

export default function AgentTeamsPage() {
  const { theme } = useTheme();
  const [selected, setSelected] = useState<DelegationSettings>({ enabled: true, mode: 'team' });
  return <div className={'tasks-page workspace-page-scroll ' + theme}>
    <div className="workspace-page-body">
      <WorkspacePageHeader title="Agent Teams" icon={<GroupsOutlinedIcon fontSize="inherit" />}
        description="Save roles and task plans to reuse in conversations and workflows." />
      <div className="team-library">
        <TeamSettings value={selected} onChange={setSelected} management
          renderStart={team => <StartChat key={team.id} team={team} />} />
        <p className="small">You can also choose a saved team in chat settings or a workflow agent step. Open the team on a reply to see its plan, messages and deliverables.</p>
      </div>
    </div>
  </div>;
}

function StartChat({ team }: Readonly<{ team: TeamPreset }>) {
  const id = useId();
  const { addConversation, setActiveConversation } = useConversation();
  const { selectedModel, modelCatalog, catalogStatus } = useModels();
  const choices = modelCatalog?.filter(model => model.supportsTools) ?? [];
  const [picked, setPicked] = useState('');
  const model = choices.find(item => item.id === (picked || selectedModel))?.id;
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const current = useRef<HTMLDivElement>(null);
  const start = async () => {
    if (!model || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const chat = await addConversation(team.name, model, undefined, undefined, {
        activate: false, projectId: team.projectId,
        delegation: { enabled: true, mode: 'team', teamId: team.id },
      });
      if (!chat) throw new Error('Missing team conversation');
      if (current.current) await setActiveConversation(chat);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return <div className="my-3" ref={current}>
    <Form.Label htmlFor={id}>Lead model</Form.Label>
    <div className="d-flex flex-wrap gap-2">
      <Form.Select id={id} value={model ?? ''} disabled={busy} style={{ flex: '1 1 14rem', minWidth: 0 }}
        onChange={event => setPicked(event.target.value)}>
        {!model && <option disabled value="">{catalogStatus === 'loading' ? 'Loading models…' : 'Choose a model with tool support'}</option>}
        {choices.map(item => <option key={item.id} value={item.id}>{item.id}</option>)}
      </Form.Select>
      <Button disabled={!model || busy} onClick={() => void start()}>{busy ? 'Opening…' : 'Start team chat'}</Button>
    </div>
    <p className="team-hint mt-2">The team starts when you send a request in the new chat. Workers may incur additional charges.</p>
    {failed && <p role="alert">Couldn’t open the new chat. Check your conversations before trying again.</p>}
  </div>;
}
