import { ConfigService } from "@gaia-framework/config";
import { injectable, inject } from "inversify";
import CoreTypes from "../../../../di/types.js";

export interface WeatherInfo {
  location: string;
  temperature: string;
  unit: string;
  forecast: string[];
}

@injectable()
export default class WeatherService {
  private readonly apiBaseUrl = 'https://api.openweathermap.org/data/2.5';

  constructor(
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {}

  public async getCurrentWeather(params: { location: string, unit?: string }): Promise<string> {
    const { location, unit = "fahrenheit" } = params;
    
    const units = unit === 'fahrenheit' ? 'imperial' : 'metric';
    const apiKey = this.configService.getString('integrations.weather.openWeather.apiKey');

    const queryString = `q=${location},US&units=${units}&appid=${apiKey}`;
    const url = `${this.apiBaseUrl}/weather?${queryString}`;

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