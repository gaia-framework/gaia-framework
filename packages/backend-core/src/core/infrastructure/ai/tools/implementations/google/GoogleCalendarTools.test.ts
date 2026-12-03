import { expect } from 'chai';
import sinon from 'sinon';
import { ConfigService } from '@gaia-framework/config';
import { GoogleCalendarTool } from './GoogleCalendarTools.js';
import type { CalendarIntegrationService, CalendarMutationPreview } from '../../../../../../shared/integrations/calendar/CalendarIntegrationService.js';

describe('GoogleCalendarTool', () => {
  const sandbox = sinon.createSandbox();
  let service: sinon.SinonStubbedInstance<CalendarIntegrationService>;
  let config: sinon.SinonStubbedInstance<ConfigService>;
  let tool: GoogleCalendarTool;

  beforeEach(() => {
    service = {
      availableCapabilities: stubMethod<'availableCapabilities'>(),
      prepareRead: stubMethod<'prepareRead'>(),
      read: stubMethod<'read'>(),
      prepareMutation: stubMethod<'prepareMutation'>(),
      executeMutation: stubMethod<'executeMutation'>(),
      setPreferredCalendar: stubMethod<'setPreferredCalendar'>(),
    };
    config = sandbox.createStubInstance(ConfigService);
    tool = new GoogleCalendarTool(service, config);
  });

  afterEach(() => sandbox.restore());

  function stubMethod<K extends keyof CalendarIntegrationService>() {
    return sandbox.stub<Parameters<CalendarIntegrationService[K]>, ReturnType<CalendarIntegrationService[K]>>();
  }

  it('remains operator-disabled and exposes read/write tools only for enabled provider capabilities', async () => {
    expect(tool.getEnabledOverride()).to.equal(false);
    config.getOptionalBoolean.withArgs('integrations.google.enabled').returns(true);

    expect(tool.getEnabledOverride()).to.be.undefined;
    service.availableCapabilities.resolves(['calendar.read']);

    expect(await tool.isAvailableForUser('google_calendar_events', 'owner')).to.equal(true);
    expect(await tool.isAvailableForUser('google_calendar_create', 'owner')).to.equal(false);
    expect(await tool.isAvailableForUser('unknown', 'owner')).to.equal(false);
  });

  it('marks every mutation mandatory exact approval regardless of deployment approval settings', () => {
    const specs = tool.getFunctions();

    expect(specs).to.have.length(8);

    for (const spec of specs.filter(spec => /_(create|update|cancel|respond)$/.test(spec.schema.name))) {
      expect(spec.approval).to.include({ mode: 'always', mandatory: true, preview: 'exact', approvalCategory: 'calendar_write' });
    }
  });

  it('prepares the frozen human-readable identity and refuses direct mutation without a durable Run', async () => {
    const preview: CalendarMutationPreview = {
      provider: 'google',
      providerAccountId: 'account',
      accountEmail: 'me@example.com',
      calendarId: 'primary',
      calendarName: 'Work',
      operation: 'create',
      changes: { summary: 'Review' },
      sendUpdates: 'all',
      digest: 'hash',
    };
    service.prepareMutation.resolves(preview);

    expect(await tool.prepareArguments('google_calendar_create', { changes: { summary: 'Review' } }, 'owner')).to.equal(preview);

    const spec = tool.getFunctions().find(item => item.schema.name === 'google_calendar_create')!;
    let failure: unknown;

    try { await spec.handler(preview, 'owner'); } catch (error) { failure = error; }

    expect(failure).to.have.property('code', 'tool_approval_required');
    sinon.assert.notCalled(service.executeMutation);
  });
});
