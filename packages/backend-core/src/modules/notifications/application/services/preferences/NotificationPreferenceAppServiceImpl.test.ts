import { expect } from 'chai';
import sinon from 'sinon';
import { NotificationPreferenceAppServiceImpl } from './NotificationPreferenceAppServiceImpl.js';
import { createDefaultNotificationPreferences, resolveNotificationPreferenceCategory } from '../../../domain/models/NotificationPreference.js';
import type { UserPreferencesRepository } from '../../../../user/domain/ports/repositories/UserPreferencesRepository.js';

describe('NotificationPreferenceAppServiceImpl', () => {
  it('returns default preferences when no record exists', async () => {
    const repository: sinon.SinonStubbedInstance<UserPreferencesRepository> = {
      getByUserId: sinon.stub().resolves(null),
      save: sinon.stub(),
    } as unknown as sinon.SinonStubbedInstance<UserPreferencesRepository>;

    const service = new NotificationPreferenceAppServiceImpl(repository);
    const result = await service.getPreferences('user-1');

    expect(result.categories).to.deep.equal(createDefaultNotificationPreferences('user-1').categories);
    expect(result.categories.device_rules).to.deep.equal({ toast: true, push: false });
  });

  it('maps connected-device event-rule notifications to the device-rules preference category', () => {
    expect(resolveNotificationPreferenceCategory('connected_device.event_rule.triggered')).to.equal('device_rules');
  });

  it('hydrates watcher defaults over stored preferences and lets owners change each channel', async () => {
    const repository = {
      getByUserId: sinon.stub().resolves({
        userId: 'owner',
        preferences: { notifications: { device_rules: { toast: false, push: true } } },
        updatedAt: new Date(),
      }),
      save: sinon.stub().resolves(),
    } as unknown as UserPreferencesRepository;
    const service = new NotificationPreferenceAppServiceImpl(repository);

    const existing = await service.getPreferences('owner');
    expect(resolveNotificationPreferenceCategory('watcher.match')).to.equal('watchers');
    expect(resolveNotificationPreferenceCategory('workflow.notification')).to.equal('workflows');
    expect(existing.categories.workflows).to.deep.equal({ toast: true, push: false });
    expect(existing.categories.watchers).to.deep.equal({ toast: true, push: false });
    expect(existing.categories.device_rules).to.deep.equal({ toast: false, push: true });

    const updated = await service.updatePreferences('owner', { categories: { watchers: { toast: false, push: true } } });
    expect(updated.categories.watchers).to.deep.equal({ toast: false, push: true });
    expect(updated.categories.device_rules).to.deep.equal(existing.categories.device_rules);
  });

  it('merges partial channel updates without dropping existing defaults', async () => {
    const existing = createDefaultNotificationPreferences('user-1', new Date('2026-04-17T00:00:00.000Z'));
    const repository: sinon.SinonStubbedInstance<UserPreferencesRepository> = {
      getByUserId: sinon.stub().resolves({
        userId: 'user-1',
        preferences: {
          notifications: existing.categories,
          appearance: { theme: 'dark' },
        },
        createdAt: existing.createdAt,
        updatedAt: existing.updatedAt,
      }),
      save: sinon.stub().callsFake(async (value) => value),
    } as unknown as sinon.SinonStubbedInstance<UserPreferencesRepository>;

    const service = new NotificationPreferenceAppServiceImpl(repository);
    const result = await service.updatePreferences('user-1', {
      categories: {
        scheduled_tasks: { toast: true },
        integrations: { push: true },
      },
    });

    expect(result.categories.scheduled_tasks).to.deep.equal({ toast: true, push: false });
    expect(result.categories.integrations).to.deep.equal({ toast: false, push: true });
    expect(result.categories.security).to.deep.equal({ toast: false, push: false });
    sinon.assert.calledWithMatch(repository.save as sinon.SinonStub, {
      preferences: {
        notifications: result.categories,
        appearance: { theme: 'dark' },
      },
    });
    sinon.assert.calledOnce(repository.save as sinon.SinonStub);
  });
});
