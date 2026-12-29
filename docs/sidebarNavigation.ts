import type { Options } from '@docusaurus/plugin-content-docs';

type SidebarGenerator = NonNullable<Options['sidebarItemsGenerator']>;

type Sidebar = Awaited<ReturnType<SidebarGenerator>>;

type SidebarItem = Sidebar[number];

type Category = Extract<SidebarItem, { type: 'category' }>;

type TopicGroup = {
  label: string;
  slug: string;
  description: string;
  docIds: readonly string[];
};

function topic(
  section: string,
  slug: string,
  label: string,
  description: string,
  documents: readonly string[],
): TopicGroup {
  return {
    label,
    slug: `/category/${section}/${slug}`,
    description,
    docIds: documents.map(document => `${section}/${document}`),
  };
}

const topicGroups: Record<string, readonly TopicGroup[]> = {
  'Core Concepts': [
    topic('core-concepts', 'ai-personalization', 'AI & Personalization',
      'Models, knowledge, and the instructions that personalize GAIA.',
      ['activity', 'work-lookup', 'autonomous-planning', 'parameterized-routines', 'planning-evaluation', 'activity-recovery', 'delegated-releases', 'dependency-preparation', 'adaptive-identity', 'assistants', 'embeddings', 'instructions', 'llms', 'memory', 'proactive-intelligence', 'contextual-planning']),
    topic('core-concepts', 'api-integrations', 'API & Integrations',
      'Connect applications and extend GAIA with tools, plugins, and integrations.',
      ['api', 'http-reference', 'sdks', 'integrations', 'mcp', 'plugins', 'tools', 'webhooks']),
    topic('core-concepts', 'authentication-accounts', 'Authentication & Accounts',
      'Account identity, authentication, assurance, and account lifecycle.',
      ['auth', 'linked-identities', 'assurance-and-passkeys', 'account-deletion']),
    topic('core-concepts', 'configuration-infrastructure', 'Configuration & Infrastructure',
      'Runtime configuration, environment variables, local networking, and observability.',
      ['config', 'configuration-reference', 'env', 'nginx', 'observability']),
    topic('core-concepts', 'data-storage', 'Data & Storage',
      'Understand persistent data and configure database and object storage.',
      ['database', 'storage']),
    topic('core-concepts', 'execution-conversations', 'Execution & Conversations',
      'Conversations, Runs, realtime events, and isolated execution environments.',
      ['runs', 'subagents', 'watchers', 'workflows', 'conversation-state', 'realtime', 'live', 'runtimes', 'workflow-runs']),
  ],
  'Using GAIA': [
    topic('using-gaia', 'agents-connected-devices', 'Agents & Connected Devices',
      'Choose and operate local agents, device runtimes, control transports, and realtime media.',
      [
        'azure-event-grid-mqtt',
        'connected-devices',
        'connected-devices-in-your-app',
        'custom-device-runtimes',
        'device-runtimes',
        'linux-agent',
        'local-agent',
        'mqtt-connected-devices',
        'realtime-media'
      ]),
    topic('using-gaia', 'gaia-code', 'GAIA Code',
      'Install a client, approve a repository and review coding tasks.',
      ['gaia-code', 'gaia-code-server', 'gaia-code-workspace', 'gaia-code-speech', 'gaia-code-chrome']),
    topic('using-gaia', 'code-review', 'Code Review',
      'Set up, operate, and secure GAIA code review for GitHub pull requests.',
      ['code-review', 'code-review-github-app-setup', 'code-review-operations', 'code-review-security']),
    topic('using-gaia', 'command-line', 'Command Line',
      'Use the GAIA user CLI and the separate administrator CLI.',
      ['admin-cli', 'cli']),
    topic('using-gaia', 'speech-transcription', 'Speech & Transcription',
      'Discover speech models, transcribe audio, and configure transcription.',
      [
        'speech',
        'transcription',
      ]),
    topic('using-gaia', 'alibaba-cloud', 'Alibaba Cloud', 'Configure Qwen Responses, Qwen Image and HappyHorse.', ['alibaba-model-studio']),
    topic('using-gaia', 'meta-models', 'Meta Models',
      'Configure Muse Spark, image generation, and transcription.',
      ['meta-providers']),
  ],
  'Agents & Connected Devices': [
    topic('using-gaia', 'agents-connected-devices/mqtt', 'MQTT',
      'Configure MQTT connected-device transport with a local broker or Azure Event Grid.',
      ['mqtt-connected-devices', 'azure-event-grid-mqtt']),
  ],
  Deployment: [
    topic('deployment', 'self-hosting', 'Single-host Compose',
      'Install on one host, back up your data, then optionally publish GAIA or connect devices and services.',
      ['self-hosted', 'self-hosted-backup', 'mac-cloudflare', 'self-hosted-integrations']),
    topic('deployment', 'kubernetes', 'Kubernetes & Helm',
      'Install the backend chart, choose process roles and optionally automate delivery with Argo CD.',
      ['kubernetes', 'multi-instance', 'argocd']),
    topic('deployment', 'authentication-access', 'Authentication & clients',
      'Set up the owner, sign-in providers, workspace integrations and Android client access.',
      ['authentication-setup', 'owner-bootstrap', 'google-sign-in', 'google-workspace', 'microsoft-workspace', 'android-client']),
    topic('deployment', 'maintenance', 'Releases & database upgrades',
      'Choose a release channel and plan PostgreSQL upgrades.',
      ['versioning', 'postgresql']),
  ],
};

const sidebarLabels: Record<string, string> = {
  'deployment/self-hosted': 'Install with Docker Compose',
  'deployment/mac-cloudflare': 'Publish with Cloudflare on macOS',
  'deployment/self-hosted-backup': 'Back up and restore',
  'deployment/self-hosted-integrations': 'Connect devices, bots and live media',
  'core-concepts/config': 'Configuration',
  'core-concepts/plugins': 'Plugins',
  'core-concepts/runs': 'Runs',
  'core-concepts/workflow-runs': 'Workspace Execution',
  'using-gaia/gaia-code': 'Overview and setup',
  'using-gaia/code-review-github-app-setup': 'GitHub App Setup',
  'using-gaia/code-review-operations': 'Operations',
  'using-gaia/code-review-security': 'Security Model',
  'using-gaia/connected-devices': 'Connected Devices',
  'using-gaia/connected-devices-in-your-app': 'Devices for Application Consumers',
  'using-gaia/device-runtimes': 'Device Runtimes',
  'using-gaia/linux-agent': 'Linux Computer Agent',
  'using-gaia/mqtt-connected-devices': 'MQTT Connected Devices',
  'using-gaia/realtime-media': 'Realtime Media',
  'using-gaia/live/live-hosting': 'Voice Hosting',
  'using-gaia/live/live-consumers': 'Voice for Application Consumers',
  'using-gaia/live/live-voice-operations': 'GPT-Live Operations',
};

// The four run modes follow the decision guide, followed by platform-specific and shared references.
const deploymentOrder = [
  'deployment/run-gaia',
  'getting-started/setup',
  'deployment/overriding-containers',
  'deployment/container-images',
  'Single-host Compose',
  'Kubernetes & Helm',
  'Azure',
  'Authentication & clients',
  'Releases & database upgrades',
];

const alphabetical = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

// These guides build on earlier concepts; other categories remain alphabetical.
const readingOrderCategories = new Set([
  'Getting Started',
  'Single-host Compose',
  'Kubernetes & Helm',
  'Authentication & clients',
  'Releases & database upgrades',
  'Authentication & Accounts',
  'Execution & Conversations',
  'MQTT',
  'GAIA Code',
]);

function groupTopics(category: Category): Sidebar {
  const groups = topicGroups[category.label] ?? [];
  const assignedIds = new Set(groups.flatMap(group => [...group.docIds]));
  const categories: Category[] = groups.flatMap(group => {
    const items = group.docIds.flatMap(id =>
      category.items.filter(item => item.type === 'doc' && item.id === id));

    return items.length === 0 ? [] : [
      {
        type: 'category',
        label: group.label,
        collapsed: true,
        collapsible: true,
        link: {
          type: 'generated-index',
          slug: group.slug,
          description: group.description,
        },
        items,
      }
    ];
  });

  // Unassigned pages and existing categories stay visible, including future docs.
  return [
    ...category.items.filter(item => item.type !== 'doc' || !assignedIds.has(item.id)),
    ...categories,
  ];
}

export const sidebarItemsGenerator: SidebarGenerator = async args => {
  const generated = await args.defaultSidebarItemsGenerator(args);
  const titles = new Map(args.docs.map(doc => [doc.id, doc.title]));

  function displayedLabel(item: SidebarItem): string {
    if (item.type === 'doc' || item.type === 'ref') {
      return item.label ?? titles.get(item.id) ?? item.id;
    }

    return 'label' in item ? item.label : '';
  }

  function organize(item: SidebarItem): SidebarItem {
    if (item.type === 'doc' || item.type === 'ref') {
      const label = sidebarLabels[item.id];

      return label ? { ...item, label } : item;
    }

    if (item.type !== 'category')
      return item;

    const children = groupTopics(item).map(organize);

    if (item.label === 'Deployment') {
      children.push({ type: 'ref', id: 'getting-started/setup', label: 'Develop locally with Yarn' });
      const position = (child: SidebarItem) => {
        const key = child.type === 'doc' || child.type === 'ref' ? child.id : displayedLabel(child);
        const index = deploymentOrder.indexOf(key);
        return index === -1 ? deploymentOrder.length : index;
      };
      children.sort((left, right) => position(left) - position(right));
    } else if (!readingOrderCategories.has(item.label)) {
      children.sort((left, right) => alphabetical.compare(displayedLabel(left), displayedLabel(right)));
    }

    return { ...item, items: children };
  }

  // Preserve the top-level reading order and existing generated category links.
  return generated.map(organize);
};
