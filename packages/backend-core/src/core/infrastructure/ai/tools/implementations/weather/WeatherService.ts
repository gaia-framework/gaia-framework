import { ConfigService } from "@gaia-framework/config";
import { injectable, inject } from "inversify";
import CoreTypes from "../../../../di/types.js";
import { z } from 'zod';

const places = z.array(z.object({
  name: z.string().trim().min(1),
  state: z.string().trim().min(1).optional(),
  country: z.string(),
  lat: z.number(),
  lon: z.number()
}));

export interface WeatherInfo {
  location: string;
  temperature: string;
  unit: string;
  forecast: string[];
}

function normalizeLocation(value: string): string {
  let end = value.length;
  while (end > 0 && (value[end - 1] === ',' || /\s/u.test(value[end - 1]))) end -= 1;

  return value.slice(0, end).trimStart();
}

@injectable()
export default class WeatherService {
  private readonly apiBaseUrl = 'https://api.openweathermap.org/data/2.5';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {}

  private async resolveCity(city: string, apiKey: string) {
    const query = new URLSearchParams({ q: city + ',US', limit: '5', appid: apiKey });
    const response = await fetch('https://api.openweathermap.org/geo/1.0/direct?' + query, {
      signal: AbortSignal.timeout(3_000)
    });
    if (!response.ok) throw new Error(`Weather location lookup failed (${response.status}).`);

    const matches = places.parse(await response.json()).filter(place => place.country === 'US');
    if (matches.length === 1 && matches[0].state) return matches[0];
  }

  public async getCurrentWeather(params: { location: string, unit?: string }, voice = false): Promise<string> {
    const { unit = "fahrenheit" } = params;
    let location = normalizeLocation(params.location);
    const units = unit === 'fahrenheit' ? 'imperial' : 'metric';
    const apiKey = this.configService.getString('integrations.weather.openWeather.apiKey');
    const query = new URLSearchParams({ units, appid: apiKey });

    // An interrupted caption can end at the city. A bare city query can
    // silently select a completely different state and still return HTTP 200.
    if (voice && !location.includes(',')) {
      const place = await this.resolveCity(location, apiKey);
      if (!place) return JSON.stringify({ clarification: 'Which US state should I use for the weather lookup?' });

      location = place.name + ', ' + place.state;
      query.set('lat', String(place.lat));
      query.set('lon', String(place.lon));
    } else {
      query.set('q', location + ',US');
    }

    const url = `${this.apiBaseUrl}/weather?${query}`;

    const response = await fetch(url, {
      method: 'GET'
    });

    if (!response.ok) {
      throw new Error(`Failed to retrieve weather data: ${response.status} - ${response.statusText}`);
    }

    const weatherData: any = await response.json();
    const weatherInfo: WeatherInfo = {
      location: location,
      temperature: String(weatherData.main.temp),
      unit: unit,
      forecast: [
        weatherData.weather[0].main, weatherData.weather[1]?.main
      ]
    };

    return JSON.stringify(weatherInfo);
  }
}
