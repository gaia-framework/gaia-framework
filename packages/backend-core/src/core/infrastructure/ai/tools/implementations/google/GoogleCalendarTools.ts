import { inject, injectable, optional } from 'inversify';
import type { DeskPreparation } from '../../../../../../shared/integrations/DeskPreparation.js';
import type { ConfigService } from '@gaia-framework/config';
import type { CalendarIntegrationService } from '../../../../../../shared/integrations/calendar/CalendarIntegrationService.js';
import { SharedTypes } from '../../../../../../shared/di/types.js';
import { CalendarTool } from '../calendar/CalendarTools.js';
import type { CalendarRuns, CalendarPrivacy } from '../calendar/CalendarContacts.js';
import CoreTypes from '../../../../di/types.js';

@injectable()
export class GoogleCalendarTool extends CalendarTool {
  readonly id = 'google_calendar';
  readonly description = 'Read and manage Google Calendar with exact approved changes.';

  constructor(
    @inject(SharedTypes.GoogleCalendarService) calendar: CalendarIntegrationService,
    @inject(SharedTypes.ConfigService) config: ConfigService,
    @inject(SharedTypes.DeskPreparation) @optional() desk?: DeskPreparation,
    @inject(CoreTypes.RunRepository) @optional() runs?: CalendarRuns,
    @inject(CoreTypes.CognitiveMemoryStore) @optional() privacy?: CalendarPrivacy,
  ) {
    super(calendar, config, 'google', desk, runs, privacy);
  }
}
