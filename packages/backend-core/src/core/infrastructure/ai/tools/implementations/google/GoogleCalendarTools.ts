import { inject, injectable } from 'inversify';
import type { ConfigService } from '@gaia-framework/config';
import type { CalendarIntegrationService } from '../../../../../../shared/integrations/calendar/CalendarIntegrationService.js';
import { SharedTypes } from '../../../../../../shared/di/types.js';
import { CalendarTool } from '../calendar/CalendarTools.js';

@injectable()
export class GoogleCalendarTool extends CalendarTool {
  readonly id = 'google_calendar';
  readonly description = 'Read and manage Google Calendar with exact approved changes.';

  constructor(
    @inject(SharedTypes.GoogleCalendarService) calendar: CalendarIntegrationService,
    @inject(SharedTypes.ConfigService) config: ConfigService,
  ) {
    super(calendar, config, 'google');
  }
}
