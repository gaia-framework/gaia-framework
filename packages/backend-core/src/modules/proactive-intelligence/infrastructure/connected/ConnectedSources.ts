import CoreTypes from '../../../../core/infrastructure/di/types.js';
import { investigator } from '../persistence/InvestigationStore.js';
import type { ConfigService } from '@gaia-framework/config';
import type { Goal } from '../../domain/continuity/Continuity.js';
import { goalChecks } from './github/GoalChecks.js';
import type { Container } from 'inversify';
import { SharedTypes } from '../../../../shared/di/types.js';
import { DeviceTypes } from '../../../devices/infrastructure/di/types.js';
import { IntegrationTypes } from '../../../integrations/infrastructure/di/types.js';
import type { Account, SourceDiagnostic } from '../../application/Ports.js';
import { personal, type Candidate, type Scope, type Source } from '../../domain/Insight.js';
import {
  collectBounded,
  commitments,
  isolated,
  type Binding,
  type Connector,
  type ReadContext,
} from './Binding.js';
import { DeviceInsights } from './devices/DeviceInsights.js';
import { Cooldowns, SourceChecks, SourceError } from './SourceChecks.js';
import { GitHubDependencies } from './github/GitHubDependencies.js';
import { CalendarInsights } from './workspace/CalendarInsights.js';
import { MailInsights } from './workspace/MailInsights.js';
import type { Office } from './workspace/Accounts.js';

type Feature = 'github' | 'device' | 'calendar' | 'mail';
interface Adapter {
  feature: Feature;
  create(): Connector;
}

function eligible(feature: Feature, context: ReadContext) {
  const { account, scope } = context;
  const { categories, sources } = account.settings;
  if (!sources.some((source) => source.startsWith(feature + ':'))) return false;
  // Ambient account data has no project attribution. Only a direct owner reference in a
  // matching commitment may join an external record to a scoped destination.
  if (feature === 'calendar' || feature === 'device') {
    if (scope.projectId || scope.assistantId) return false;
    if (feature === 'calendar') return categories.includes('meeting');
    return categories.includes('device') || categories.includes('trend');
  }
  if (feature === 'mail' && !scope.projectId && !scope.assistantId && !account.settings.shadow
    && account.continuity?.mailFollowUps?.some(row => row.status === 'due' || row.status === 'check'))
    return categories.includes('follow_up');
  if (!commitments(context).length) return false;
  return categories.includes(feature === 'github' ? 'dependency' : 'follow_up');
}

export class ConnectedSources {
  private readonly cooldowns = new Cooldowns();

  constructor(private readonly services: Container) {}
  async checkSteps(account: Account, goals: Goal[]) {
    const github = this.adapters().find((a) => a.feature === 'github');
    const selected = account.settings.sources.some((s) => s.startsWith('github:'));
    const connector =
      selected && github
        ? await Promise.resolve()
            .then(() => github.create())
            .catch(() => undefined)
        : undefined;
    return goalChecks(account, goals, connector);
  }

  async catalog(userId: string): Promise<Source[]> {
    const groups = await Promise.all(
      this.adapters().map((adapter) =>
        isolated(async (signal) => {
          const bindings = await adapter.create().bindings(userId, signal);
          return bindings.map((binding) => binding.source);
        }),
      ),
    );
    return [...new Map(groups.flat().map((source) => [source.id, source])).values()];
  }

  async collect(
    account: Account,
    scope: Scope,
    now: number,
    base: Candidate[],
    report?: (event: SourceDiagnostic) => void,
  ): Promise<Candidate[]> {
    const grants = account.settings.sources;
    if (!account.settings.enabled || account.settings.paused) return [];
    if (scope.projectId && !grants.includes('project:' + scope.projectId)) return [];
    if (scope.assistantId && !grants.includes('assistant:' + scope.assistantId)) return [];
    const checks = new SourceChecks(account, now, this.cooldowns);
    const context: ReadContext = {
      account,
      scope,
      now,
      base,
      failed: (source, error) => checks.failed(source, error),
      permitted: (source) => checks.ready(source),
    };
    const selected = this.adapters().filter((adapter) => eligible(adapter.feature, context));
    const features = new Set<string>(selected.map((adapter) => adapter.feature));
    if (features.has('calendar')) features.add('document');
    const attempted = grants.filter((id) => features.has(id.split(':')[0]));
    const ready = attempted.filter((id) => checks.ready(id));
    const groups = await Promise.all(
      selected.map((adapter) =>
        this.read(adapter, context, ready, checks, (binding, signal) => binding.read(context, signal)),
      ),
    );
    checks.finish(attempted, report);
    return groups.flat().filter((item) => item.evidence.every((e) => grants.includes(e.source)));
  }

  async appointments(account: Account, now: number) {
    const selected = account.settings.sources.filter(id => id.startsWith('calendar:'));
    const checks = new SourceChecks(account, now, this.cooldowns);
    const ready = selected.filter(id => checks.ready(id));
    const context: ReadContext = { account, now, scope: personal, base: [],
      failed: (id, error) => checks.failed(id, error) };
    const groups = await Promise.all(this.adapters().filter(a => a.feature === 'calendar').map(adapter =>
      this.read(adapter, context, ready, checks, async (binding, signal) => {
        if (!binding.appointments) throw new SourceError('incomplete');
        return binding.appointments(context, signal);
      })));
    let incomplete = false;
    checks.finish(selected, ({ status }) => { if (status !== 'ok') incomplete = true; });
    return { items: groups.flat(), incomplete };
  }

  async calendarWindow(account: Account, now: number, until: number) {
    const selected = account.settings.sources.filter((id) => id.startsWith('calendar:'));
    const checks = new SourceChecks(account, now, this.cooldowns);
    const ready = selected.filter((id) => checks.ready(id));
    const context: ReadContext = {
      account,
      now,
      scope: personal,
      base: [],
      failed: (id, error) => checks.failed(id, error),
    };
    const groups = await Promise.all(
      this.adapters()
        .filter((a) => a.feature === 'calendar')
        .map((adapter) =>
          this.read(adapter, context, ready, checks, async (binding, signal) => {
            if (!binding.calendarWindow) throw new SourceError('incomplete');
            return binding.calendarWindow(context, signal, until);
          }),
        ),
    );
    let incomplete = false;
    checks.finish(selected, ({ status }) => {
      if (status !== 'ok') incomplete = true;
    });
    return { busy: groups.flat(), incomplete };
  }
  async busy(account: Account, now: number): Promise<boolean> {
    const settings = account.settings;
    if (!settings.enabled || settings.paused || settings.shadow || !settings.respectAvailability)
      return false;
    const selected = settings.sources.filter((id) => id.startsWith('calendar:') || id.startsWith('device:'));
    if (!selected.length) return false;
    const checks = new SourceChecks(account, now, this.cooldowns);
    const ready = selected.filter((id) => checks.ready(id));
    const context: ReadContext = {
      account,
      now,
      scope: personal,
      base: [],
      failed: (source, error) => checks.failed(source, error),
    };
    const probes = this.adapters().filter(({ feature }) => feature === 'calendar' || feature === 'device');
    const results = await Promise.all(
      probes.map((adapter) =>
        this.read(adapter, context, ready, checks, async (binding, signal) =>
          binding.busy ? [await binding.busy(context, signal)] : [],
        ),
      ),
    );
    let incomplete = false;
    checks.finish(selected, ({ status }) => {
      if (status !== 'ok') incomplete = true;
    });
    if (results.some((values) => values.includes(true))) return true;
    // Lost grants, incomplete reads, rate limits and timeouts defer alerts as unknown.
    if (incomplete) throw new SourceError('incomplete');
    return false;
  }

  private async read<T>(
    adapter: Adapter,
    context: ReadContext,
    ready: string[],
    checks: SourceChecks,
    inspect: (binding: Binding, signal: AbortSignal) => Promise<T[]>,
  ) {
    const prefix = adapter.feature + ':';
    if (!ready.some((id) => id.startsWith(prefix))) return [];
    return isolated(
      async (signal) => {
        const bindings = await adapter
          .create()
          .bindings(context.account.userId, signal, ready, context.failed);
        const allowed = bindings.filter((binding) => ready.includes(binding.source.id));
        return collectBounded(
          allowed,
          async (binding) => {
            const items = await inspect(binding, signal);
            signal.throwIfAborted();
            checks.checked(binding.source.id);
            return items;
          },
          signal,
          (error, binding) => checks.failed(binding.source.id, error),
        );
      },
      (error) => checks.discoveryFailed(prefix, error),
    );
  }

  private adapters(): Adapter[] {
    const config = this.services.get<ConfigService>(SharedTypes.ConfigService);
    const candidates: Adapter[] = [
      {
        feature: 'github',
        create: () =>
          new GitHubDependencies(
            this.services.get(IntegrationTypes.IntegrationAppService),
            this.services.get(SharedTypes.GitHubInteractiveCredentialProvider),
            (a, source, signal) => investigator(this.services.get(CoreTypes.KnexClient), a, source, signal),
          ),
      },
      {
        feature: 'device',
        create: () => new DeviceInsights(this.services.get(DeviceTypes.ConnectedDeviceAppService)),
      },
      ...this.workspaces('google'),
      ...this.workspaces('microsoft'),
    ];
    return candidates.filter(
      ({ feature }) => config.getOptionalBoolean('proactiveIntelligence.' + feature + 'Enabled') !== false,
    );
  }

  private workspaces(provider: Office['provider']): Adapter[] {
    const services = this.services;
    const office = (): Office =>
      provider === 'google'
        ? { provider, client: services.get(SharedTypes.GoogleIntegrationService) }
        : { provider, client: services.get(SharedTypes.MicrosoftIntegrationService) };
    const calendar =
      provider === 'google' ? SharedTypes.GoogleCalendarService : SharedTypes.MicrosoftCalendarService;
    return [
      { feature: 'calendar', create: () => new CalendarInsights(office(), services.get(calendar)) },
      {
        feature: 'mail',
        create: () =>
          new MailInsights(
            office(),
            provider === 'microsoft'
              ? {
                  accounts: services.get(IntegrationTypes.MicrosoftIntegrationAppService),
                  graph: services.get(IntegrationTypes.MicrosoftGraphGateway),
                }
              : undefined,
          ),
      },
    ];
  }
}
