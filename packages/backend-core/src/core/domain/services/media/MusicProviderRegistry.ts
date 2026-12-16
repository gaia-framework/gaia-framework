import {
  MusicGenerationFailure,
  type MusicGenerationModelInfo,
  type MusicGenerationProvider,
} from '../../ports/ai/music/MusicGenerationProvider.js';

interface Registration {
  model: MusicGenerationModelInfo;
  provider: MusicGenerationProvider;
}

export class MusicProviderRegistry {
  private readonly providerIds = new Set<string>();
  private readonly registrations = new Map<string, Registration>();

  register(provider: MusicGenerationProvider) {
    if (!provider.id || /[\s/]/.test(provider.id) || this.providerIds.has(provider.id)) {
      throw new Error(`Invalid or duplicate music provider: ${provider.id}`);
    }

    const models = provider.getModels();
    const ids = new Set<string>();
    for (const model of models) {
      // A saved continuation belongs to one provider, even if the enabled set changes on restart.
      if (model.provider !== provider.id || model.type !== 'music' ||
          !model.id.startsWith(provider.id + '/') || !model.id.slice(provider.id.length + 1).trim() ||
          model.id !== model.id.trim() || model.id.length > 200 ||
          !model.capabilities.formats.length || ids.has(model.id) || this.registrations.has(model.id)) {
        throw new Error(`Invalid or duplicate music model: ${model.id}`);
      }
      ids.add(model.id);
    }

    this.providerIds.add(provider.id);
    for (const model of models) this.registrations.set(model.id, { model, provider });
  }

  models() {
    return Array.from(this.registrations.values(), entry => entry.model);
  }

  select(id?: string): Registration {
    const entry = id ? this.registrations.get(id) : this.registrations.values().next().value;
    if (!entry) {
      throw new MusicGenerationFailure('music_model_unavailable', 400, 'Choose an available music model.');
    }

    return entry;
  }
}
