import { AIExecutionFailure } from '../../errors/AIExecutionFailure.js';
import { validateImageOutputOptions, type ImageOutputOptions, type ImageOutputCapabilities } from '../../models/images/ImageOutputOptions.js';

export function validateGenerationOutputOptions(options: ImageOutputOptions, capabilities?: ImageOutputCapabilities): void {
  try { validateImageOutputOptions(options, capabilities); }
  catch (error) {
    throw new AIExecutionFailure({ code: 'provider_request_rejected', category: 'invalid_input', statusCode: 422,
      retryable: false, message: error instanceof Error ? error.message : 'Invalid image output options.' });
  }
}
