import { z } from 'zod';
import { inject, injectable } from "inversify";
import { BaseTool } from "../../base/BaseTool.js";
import { ToolFunctionSpec } from "../../base/ToolSpec.js";
import { weatherToolSchemas } from "./schemas.js";
import WeatherService from "./WeatherService.js";
import CoreTypes from "../../../../di/types.js";

const forecast = z.object({
  location: z.string().trim().min(1),
  temperature: z.string().trim().min(1).transform(Number).pipe(z.number()),
  unit: z.enum(['fahrenheit', 'celsius']),
  forecast: z.array(z.string().nullable())
});

@injectable()
export class WeatherTool extends BaseTool {
  id: string = "weather";
  description: string = "Weather tool";

  constructor(
    @inject(CoreTypes.WeatherService) private readonly weatherService: WeatherService
  ) {
    super();
  }

  getFunctions(): ToolFunctionSpec[] {
    return [
      {
        schema: weatherToolSchemas.get_current_weather,
        voiceAnswerCoverage: 'Current temperature with its unit, reported conditions, and the requested location.',
        voiceAnswer: value => {
          const weather = forecast.safeParse(typeof value === 'string' ? JSON.parse(value) : value);
          if (!weather.success) return undefined;

          const { location, temperature, unit, forecast: conditions } = weather.data;
          const [first, ...rest] = conditions.map(condition => condition?.trim()).filter((condition): condition is string => !!condition);
          if (!first) return undefined;

          const summary = [first, ...rest.map(condition => condition.toLowerCase())].join(' and ');
          const degrees = unit === 'celsius' ? 'Celsius' : 'Fahrenheit';

          return `${summary}, ${temperature} degrees ${degrees} in ${location}.`;
        },
        handler: (args, _user, _conversation, context) =>
          this.weatherService.getCurrentWeather(args, context?.voiceTaskCoordination),
      },
    ];
  }
}
