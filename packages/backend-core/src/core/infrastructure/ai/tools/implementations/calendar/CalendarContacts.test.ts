import 'reflect-metadata';
import { rejects, throws } from 'node:assert/strict';
import { expect } from 'chai';
import sinon from 'sinon';
import type { ConfigService } from '@gaia-framework/config';
import type { CalendarIntegrationService } from '../../../../../../shared/integrations/calendar/CalendarIntegrationService.js';
import type { DeskPreparation } from '../../../../../../shared/integrations/DeskPreparation.js';
import { PERSONAL_CONTEXT_SCOPE as personal } from '../../../../../domain/models/projects/ContextScope.js';
import { GoogleCalendarTool } from '../google/GoogleCalendarTools.js';
import { MicrosoftCalendarTool } from '../microsoft/MicrosoftWorkspaceTools.js';
import { bindCalendarContacts } from './CalendarContacts.js';

const contact = { email: 'owner@example.test', version: '1'.repeat(64), id: '614dc823-0c69-4627-9908-422d272b9d16' };
const selection = { changes: { summary: 'Private test' }, privateAttendees: ['Nick'] };

describe('Personal contacts in exact calendar approvals', () => {
  for (const Tool of [GoogleCalendarTool, MicrosoftCalendarTool]) {
    it(Tool.name + ' resolves guest names before approval and verifies the bound address before execution', async () => {
      const resolveAttendees = sinon.stub().resolves([contact]);
      const verifyAttendees = sinon.stub().resolves();
      const desk = { resolveAttendees, verifyAttendees, propose: sinon.stub() } as DeskPreparation;
      const prepareMutation = sinon.stub().callsFake(async (_owner, operation, args) => ({
        operation, changes: args.changes, digest: 'approved',
      }));
      const dispatched = sinon.spy();
      const executeMutation = sinon.stub().callsFake(async (_owner, _preview, context) => {
        await context.verifyAttendees();

        return dispatched();
      });
      const service = { prepareMutation, executeMutation } as unknown as CalendarIntegrationService;
      const tool = new Tool(service, {} as ConfigService, desk);
      const name = tool.id + '_create';
      for (const scope of [undefined, { ...personal, fresh: true as const },
        { ...personal, projectId: 'project', mode: 'project-only' as const }])
        await rejects(tool.prepareArguments(name, selection, 'owner', scope));
      await rejects(tool.prepareArguments(name, { ...selection, changes: { attendees: [] } }, 'owner', personal));
      await rejects(tool.prepareArguments(name, { ...selection, attendeeContacts: [] }, 'owner', personal));
      sinon.assert.notCalled(resolveAttendees);
      const preview = await tool.prepareArguments(name, selection, 'owner', personal) as Record<string, unknown>;
      expect(preview.changes).to.deep.equal({ summary: 'Private test', attendees: [{ email: contact.email }] });
      expect(preview.attendeeContacts).to.deep.equal([contact]);
      const spec = tool.getFunctions().find(entry => entry.schema.name === name)!;
      const context = { runId: 'run', invocation: { providerToolCallId: 'call' }, contextScope: personal };
      const perform = () => spec.handler(preview, 'owner', 'conversation', context as Parameters<typeof spec.handler>[3]);
      throws(() => bindCalendarContacts({ ...preview, changes: { attendees: [] } }, 'owner', desk, personal));
      const changes = { attendees: [{ email: contact.email }, { email: 'other@example.test' }] };
      throws(() => bindCalendarContacts({ ...preview, changes, attendeeContacts: [contact, contact] }, 'owner', desk, personal));
      verifyAttendees.onFirstCall().rejects(new Error('Stale contact'));
      await rejects(perform());
      sinon.assert.notCalled(dispatched);
      await perform();
      sinon.assert.calledWith(verifyAttendees, 'owner', [contact]);
      sinon.assert.calledOnce(dispatched);
      expect(executeMutation.firstCall.args[1]).not.to.have.property('attendeeContacts');
    });
  }
});
