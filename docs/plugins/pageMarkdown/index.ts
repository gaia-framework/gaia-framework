import fs from 'node:fs';
import path from 'node:path';
import type {LoadContext, Plugin} from '@docusaurus/types';
import type {LoadedContent, LoadedVersion} from '@docusaurus/plugin-content-docs';
import type {Compilation, Compiler} from 'webpack';
import {categoryPages} from './categories';
import {formatDocument, type ConfigSetting} from './format';

function emitPages(context: LoadContext, versions: LoadedVersion[], compilation: Compilation) {
  const {siteDir, baseUrl, siteConfig: {url}} = context;
  const {RawSource} = compilation.compiler.webpack.sources;
  function emitPage(permalink: string, text: string) {
    const output = path.posix.join(permalink.slice(baseUrl.length), 'index.md');
    compilation.emitAsset(output, new RawSource(text));
  }

  const media = new Map<string, string>();
  const docsDir = path.resolve(siteDir, 'docs');
  const realDocsDir = fs.realpathSync(docsDir);
  for (const asset of compilation.getAssets()) {
    if (asset.info.sourceFilename) {
      media.set(path.resolve(compilation.compiler.context, asset.info.sourceFilename), asset.name);
    }
  }
  function mediaUrl(file: string): string | undefined {
    const emitted = media.get(file);
    if (emitted) return baseUrl + emitted;
    // The image loader may inline small files in the HTML. Markdown needs a public URL.
    const relative = path.relative(docsDir, file);
    if (relative.startsWith('..') || path.isAbsolute(relative) || !/\.(?:png|svg|jpe?g|gif|webp)$/i.test(file)) {
      return undefined;
    }
    const realFile = fs.realpathSync(file);
    const realRelative = path.relative(realDocsDir, realFile);
    if (realRelative.startsWith('..') || path.isAbsolute(realRelative) || !fs.statSync(realFile).isFile()) {
      throw new Error(`Markdown images must resolve to files inside the docs directory: ${relative}`);
    }
    const asset = 'assets/doc-media/' + relative.split(path.sep).join('/');
    compilation.fileDependencies.add(file);
    compilation.emitAsset(asset, new RawSource(fs.readFileSync(realFile)));
    media.set(file, asset);
    return baseUrl + asset;
  }

  const settingsFile = path.join(siteDir, 'static/config-reference.json');
  compilation.fileDependencies.add(settingsFile);
  const settings: ConfigSetting[] = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  const sourcePath = (source: string) => path.resolve(siteDir, source.slice('@site/'.length));
  for (const version of versions) {
    const routes = new Map<string, string>();
    for (const doc of version.docs) {
      const file = sourcePath(doc.source);
      routes.set(file, doc.permalink);
      routes.set(file.slice(0, -path.extname(file).length), doc.permalink);
    }
    for (const doc of version.docs) {
      const file = sourcePath(doc.source);
      compilation.fileDependencies.add(file);
      const pageUrl = new URL(doc.permalink.replace(/\/?$/, '/'), url);
      function resolveDestination(link: string) {
        if (link.startsWith('pathname:///')) return new URL(link.slice('pathname://'.length), url).href;
        if (/^[a-z][a-z\d+.-]*:/i.test(link)) return link;
        if (!link || /^[/?#]/.test(link)) return new URL(link, pageUrl).href;
        const [relative] = link.split(/[?#]/, 1);
        const target = path.resolve(path.dirname(file), decodeURIComponent(relative));
        const route = routes.get(target) ?? mediaUrl(target);
        return new URL(route ? route + link.slice(relative.length) : link, pageUrl).href;
      }
      const source = fs.readFileSync(file, 'utf8');
      emitPage(doc.permalink, formatDocument(source, doc.title, resolveDestination, settings));
    }
    for (const [permalink, markdown] of categoryPages(version, url)) emitPage(permalink, markdown);
  }
}

/** Emit Markdown alongside each HTML route in both the development server and production build. */
export default function pageMarkdown(context: LoadContext): Plugin {
  const name = 'gaia-page-markdown';
  let versions: LoadedVersion[] = [];
  return {
    name,
    allContentLoaded({allContent}) {
      const docs = allContent['docusaurus-plugin-content-docs'].default as LoadedContent;
      versions = docs.loadedVersions;
    },
    configureWebpack(_config, isServer) {
      if (isServer) return;
      return {plugins: [{
        apply(compiler: Compiler) {
          compiler.hooks.thisCompilation.tap(name, compilation => {
            compilation.hooks.processAssets.tap(
              {name, stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL},
              () => emitPages(context, versions, compilation),
            );
          });
        },
      }]};
    },
  };
}
