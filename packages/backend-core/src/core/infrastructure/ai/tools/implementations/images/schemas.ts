import { defineFunctionToolSchemas } from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";
import { imageOutputToolProperties } from './ImageOutputToolProperties.js';

export const imageGenerationToolSchemas = defineFunctionToolSchemas({
  generate_image: {
    "name": "generate_image",
    "description": "Generate an image from a prompt",
    "parameters": {
      "type": "object",
      "properties": {
        ...imageOutputToolProperties,
        "model": {
          "type": "string",
          "description": "Optional provider-qualified image model. OpenAI GPT Image 2.6 Flare/Sunburst support static images and GIF animation; GPT Image 2.5 Flare/Sunburst, GPT Image 2, and Muse Image remain available. Omit to use the configured generation default."
        },
        "prompt": {
          "type": "string",
          "description": "The prompt to generate the image from"
        },
        "numberOfImages": {
          "type": "number",
          "description": "The number of images to generate"
        },
        "size": {
          "type": "string",
          "description": "auto or a supported WIDTHxHEIGHT. GPT Image 2/2.5/2.6 static output allows multiples of 16, edges <=3840, aspect ratio <=3:1, and 655360 to 8294400 pixels. GIF uses auto or a listed preset size. Other models use their preset sizes.",
        }
      },
      "required": ["prompt"],
    },
  },
});
