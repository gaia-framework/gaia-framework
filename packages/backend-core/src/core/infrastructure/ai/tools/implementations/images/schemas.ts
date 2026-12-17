import { defineFunctionToolSchemas } from "../../../../../domain/models/tools/schemas/FunctionToolSchema.js";
import { imageOutputToolProperties, museImageSizeGuide } from './ImageOutputToolProperties.js';

export const imageGenerationToolSchemas = defineFunctionToolSchemas({
  generate_image: {
    "name": "generate_image",
    "description": "Generate an image from a prompt. GAIA displays the result automatically. Omit Markdown image embeds and attachment links for the generated image in your reply.",
    "parameters": {
      "type": "object",
      "properties": {
        ...imageOutputToolProperties,
        operation: { type: 'string', enum: ['upscale', 'layers', 'cutout'], description: 'Use only source operations advertised by the selected model. Nano Banana 3 supports upscale, raster layers and subject cutouts. Ideogram supports upscale (2x, 4x, or 8x) and background removal. Omit for ordinary generation.' },
        sourceMediaId: { type: 'string', description: 'For a source operation, use the exact GAIA image ID selected in this conversation.' },
        "model": {
          "type": "string",
          "description": [
            "Optional provider-qualified image model. Omit to use the configured generation default.",
            "Google or Vertex Nano Banana 3 (google/nano-banana-3 or vertex/nano-banana-3) supports transparent PNG and advanced source operations.",
            "Ideogram (ideogram/ideogram-4-6 and partner models) generates PNG. Vidu Q2 (vidu/viduq2) generates one still PNG.",
            "MiniMax H3 Image (minimax/MiniMax-H3-Image or minimax/MiniMax-H3-Image-Highspeed) generates PNG, JPEG or WebP.",
            "Alibaba Cloud Qwen Image 3.0 (alibaba/qwen-image-3.0) generates one PNG.",
            "Black Forest Labs FLUX 3.1 Image (bfl/flux-3.1-image) generates a single JPEG or PNG.",
            "OpenAI GPT Image 2.6 Flare/Sunburst support static images and GIF animation. GPT Image 2.5 Flare/Sunburst and GPT Image 2 remain available.",
            "For Meta use meta/muse-image-2.0 or meta/muse-image-1.0. For reference images, use edit_image instead.",
          ].join(" "),
        },
        "prompt": {
          "type": "string",
          "description": "The prompt to generate the image from"
        },
        "numberOfImages": {
          "type": "integer",
          "minimum": 1,
          "maximum": 10,
          "description": "Number of images to generate. Defaults to one. Meta supports up to ten. Respect the selected model's limit."
        },
        "size": {
          "type": "string",
          "description": [
            "auto or a supported WIDTHxHEIGHT. MiniMax H3 Image accepts 655360 to 20000000 pixels and aspect ratios up to 3:1.",
            "FLUX 3.1 supports 250000 to 16822272 pixels and aspect ratios up to 8:1.",
            "GPT Image 2/2.5/2.6 static output allows multiples of 16, edges <=3840, aspect ratio <=3:1, and 655360 to 8294400 pixels.",
            museImageSizeGuide,
            "GIF uses auto or a listed preset size. Qwen Image 3.0 supports 262144 to 4194304 pixels and up to 8:1. Other models use their preset sizes.",
          ].join(" "),
        }
      },
      "required": ["prompt"],
    },
  },
});
