import {themes as prismThemes} from 'prism-react-renderer';
import type {Config} from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';
import {sidebarItemsGenerator} from './sidebarNavigation';
import pageMarkdown from './plugins/pageMarkdown';

const config: Config = {
  title: 'GAIA Framework',
  tagline: 'Documentation for the GAIA Framework',
  favicon: 'img/favicon.svg',

  url: 'https://docs.gaiaframework.com',
  baseUrl: '/',
  staticDirectories: ['static', 'generated'],
  plugins: [pageMarkdown],

  organizationName: 'gaia-framework',
  projectName: 'gaia-framework',

  onBrokenLinks: 'throw',
  markdown: {
    hooks: { onBrokenMarkdownLinks: 'throw' },
  },

  i18n: {
    defaultLocale: 'en',
    locales: ['en'],
  },

  presets: [
    [
      'classic',
      {
        docs: {
          sidebarPath: './sidebars.ts',
          sidebarItemsGenerator,
          editUrl:
            'https://github.com/gaia-framework/gaia-framework/tree/main/docs/',
        },
        blog: false,
        theme: {
          customCss: './src/css/custom.css',
        },
      } satisfies Preset.Options,
    ],
  ],

  themeConfig: {
    colorMode: {defaultMode: 'dark', respectPrefersColorScheme: false},
    navbar: {
      title: 'GAIA Framework',
      logo: {
        alt: 'GAIA Framework Logo',
        src: 'img/gaia-mark.svg',
      },
      items: [
        {
          type: 'docSidebar',
          sidebarId: 'tutorialSidebar',
          position: 'left',
          label: 'Docs',
        },
        {
          href: 'pathname:///api-reference/',
          target: '_self',
          label: 'API Reference',
          position: 'left',
        },
        {
          href: 'https://gaiaframework.ai/',
          label: 'GAIA website',
          position: 'right',
        },
        {
          href: 'https://github.com/gaia-framework/gaia-framework',
          label: 'GitHub',
          position: 'right',
        },
      ],
    },
    footer: {
      style: 'light',
      links: [
        {
          title: 'Docs',
          items: [
            {
              label: 'Docs',
              to: '/docs/intro',
            },
          ],
        },
        {
          title: 'More',
          items: [
            {
              label: 'GitHub',
              href: 'https://github.com/gaia-framework/gaia-framework',
            },
          ],
        },
      ],
      copyright: `Copyright © ${new Date().getFullYear()} GAIA Framework`,
    },
    prism: {
      theme: prismThemes.github,
      darkTheme: prismThemes.dracula,
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
