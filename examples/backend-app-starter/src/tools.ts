import { defineFunctionToolSchemas, type ToolSpec } from "@gaia-framework/backend-core";

const externalToolSchemas = defineFunctionToolSchemas({
  get_news: {
    name: "get_news",
    description: "Get the latest news articles from a specific source.",
    parameters: {
      type: "object",
      properties: {
        topic: {
          type: "string",
          description: "The topic to get news about.",
          example: "technology"
        }
      },
      required: ["topic"]
    },
  },
  get_jokes: {
    name: "get_jokes",
    description: "Get a random joke.",
    parameters: {
      type: "object",
      properties: {},
    },
  },
});

export const tools: ToolSpec[] = [
  {
    id: "external",
    description: "Get the latest news or a random joke.",
    isEnabled: true,
    functions: [
      {
        schema: externalToolSchemas.get_news,
        argumentDisplay: {
          fields: {
            topic: { visibility: "normal" }
          }
        },
        handler: async (args: { topic: string }) => getNews(args.topic)
      },
      {
        schema: externalToolSchemas.get_jokes,
        handler: async () => getJoke(),
      },
    ],
  }
];

export async function getNews(topic: string): Promise<string> {
  const news = "Here are the latest news articles on " + topic + ":\n\n" +
    "1. Article 1: Lorem ipsum dolor sit amet, consectetur adipiscing elit.\n" +
    "2. Article 2: Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.\n" +
    "3. Article 3: Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.\n";
  return Promise.resolve(news);
}

export async function getJoke(): Promise<string> {
  const joke = "Why did the scarecrow win an award? Because he was outstanding in his field!";
  return Promise.resolve(joke);
}
