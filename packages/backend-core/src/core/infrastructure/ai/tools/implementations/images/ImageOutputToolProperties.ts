import { imageBackgrounds, imageOutputFormats, imageQualities } from '../../../../../domain/models/images/ImageOutputOptions.js';

export const imageOutputToolProperties = {
  quality: { type: 'string', enum: [...imageQualities], description: 'Optional OpenAI GPT Image quality. xhigh/max require GPT Image 2.5 or 2.6; omit for other providers.' },
  background: { type: 'string', enum: [...imageBackgrounds], description: 'Optional background on models that advertise it, including Nano Banana 3 and supported GPT Image models. For transparent output choose PNG.' },
  outputFormat: { type: 'string', enum: [...imageOutputFormats], description: 'Optional supported output encoding. GIF requires an OpenAI GPT Image 2.6 model. Muse Image 1 supports PNG. Muse Image 2 supports PNG, JPEG and WebP.' },
  outputCompression: {
    type: 'integer',
    minimum: 0,
    maximum: 100,
    description: 'Optional JPEG/WebP output compression for OpenAI GPT Image and MiniMax H3 Image.',
  },
  frameCount: { type: 'integer', minimum: 2, maximum: 16, description: 'Optional GIF frame count for OpenAI GPT Image 2.6. Valid only with GIF output.' },
  frameDurationMs: { type: 'integer', minimum: 20, maximum: 2000, description: 'Optional GIF frame duration in milliseconds for OpenAI GPT Image 2.6. Valid only with GIF output.' },
};

export const museImageSizeGuide = 'Muse Image 1 uses preset aspect ratios. Muse Image 2 accepts auto or exact dimensions up to 4:1 and 262144 to 4608000 pixels, counting each side rounded up to the next multiple of 16.';
