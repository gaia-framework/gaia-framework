import type {LoadedVersion} from '@docusaurus/plugin-content-docs';

type SidebarItem = LoadedVersion['sidebars'][string][number];
type Card = {label: string; href: string; description?: string};

/** Export the same ordered, labeled navigation cards as each generated index. */
export function categoryPages(version: LoadedVersion, siteUrl: string): Map<string, string> {
  const docs = new Map(version.docs.map(doc => [doc.id, doc]));
  const pages = new Map<string, string>();

  function formatCard(card: Card): string {
    const label = card.label.replace(/[\\\[\]]/g, '\\$&');
    const href = new URL(card.href, siteUrl).href.replaceAll('(', '%28').replaceAll(')', '%29');
    const link = `- [${label}](${href})`;
    return card.description ? `${link} — ${card.description}` : link;
  }

  function toCard(item: SidebarItem): Card | undefined {
    switch (item.type) {
      case 'doc':
      case 'ref': {
        const doc = docs.get(item.id);
        if (!doc || doc.unlisted) return undefined;
        return {
          label: doc.frontMatter.sidebar_label ?? item.label ?? doc.title,
          href: doc.permalink,
          description: doc.description,
        };
      }
      case 'link':
        return item;
      case 'html':
        return undefined;
      case 'category': {
        const children = item.items.map(toCard).filter((card): card is Card => card !== undefined);
        const {link} = item;
        let href = children[0]?.href;
        if (link?.type === 'generated-index') {
          href = link.permalink;
          const heading = `# ${link.title ?? item.label}`;
          const cards = children.map(formatCard).join('\n');
          pages.set(href, [heading, link.description, cards].filter(Boolean).join('\n\n') + '\n');
        } else if (link?.type === 'doc') {
          const doc = docs.get(link.id);
          if (doc && !doc.unlisted) href = doc.permalink;
        }
        if (!href) return undefined;
        const count = item.items.length;
        return {
          label: item.label,
          href,
          description: item.description ?? `${count} ${count === 1 ? 'item' : 'items'}`,
        };
      }
    }
  }

  for (const sidebar of Object.values(version.sidebars)) sidebar.forEach(toCard);
  return pages;
}
