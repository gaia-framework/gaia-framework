import fetch from 'node-fetch';
import { ConfigService } from '@gaia-framework/config';
import { inject, injectable } from 'inversify';
import CoreTypes from '../../../../di/types.js';
import { LoggerService } from '../../../../../../index.js';

@injectable()
export class BingSearchService {
  private readonly API_BASE_URL = 'https://api.bing.microsoft.com/v7.0';
  private readonly apiKey: string;

  constructor(
    @inject(CoreTypes.LoggerService) private readonly loggerService: LoggerService,
    @inject(CoreTypes.ConfigService) private readonly configService: ConfigService
  ) {
    this.apiKey = this.configService.getString('integrations.news.bingNews.apiKey');
  }

  async getTopHeadlines(): Promise<any> {
    try {
      const response = await fetch(`${this.API_BASE_URL}/news?mkt=en-us`, {
        headers: {
          'Ocp-Apim-Subscription-Key': this.apiKey,
        }
      });

      if (response.ok) {
        const data: any = await response.json();
        return this.formatHeadlines(data.value);
      }

      return `Response not successful, ${response.status}`;
    } catch (error) {
      const message = `Error fetching top headlines: ${error}`
      this.loggerService.error(message);
      return message;
    }
  }

  private formatHeadlines(headlines: any[]) {
    return JSON.stringify(headlines.map(headline => ({
      name: headline.name,
      description: headline.description,
      url: headline.url
    })));
  }

  async getNewsByLocation(params: { location: string }) {
    try {
      const response = await fetch(`${this.API_BASE_URL}/search?q=${params.location} news&freshness=Day`, {
        headers: {
          'Ocp-Apim-Subscription-Key': this.apiKey,
        }
      });

      if (response.ok) {
        const data: any = await response.json();
        return this.formatHeadlines(data.news.value);
      }

      return `Response not successful, ${response.status}`;
    } catch (error) {
      const message = `Error fetching top headlines: ${error}`
      this.loggerService.error(message);
      return message;
    }
  }

  async getWebHeadlines(params: { query: string }) {
    try {
      const response = await fetch(`${this.API_BASE_URL}/search?q=${params.query}&freshness=Day`, {
        headers: {
          'Ocp-Apim-Subscription-Key': this.apiKey,
        }
      });

      if (response.ok) {
        const data: any = await response.json();
        return this.formatWebPageHeadlines(data.webPages.value);
      }

      return `Response not successful, ${response.status}`;
    } catch (error) {
      const message = `Error fetching top headlines: ${error}`
      this.loggerService.error(message);
      return message;
    }
  }

  formatWebPageHeadlines(headlines: any[]) {
    headlines.sort((a, b) => {
      const dateA = new Date(a.dateLastCrawled);
      const dateB = new Date(b.dateLastCrawled);
      return dateB.getTime() - dateA.getTime();
    });

    return headlines.map(headline => ({
      name: headline.name,
      description: headline.snippet,
      url: headline.url
    }));
  }
}