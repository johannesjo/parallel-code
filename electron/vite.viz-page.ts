import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { normalizePath, type Plugin } from 'vite';

const QUERY = '?viz-page';
const SCRIPT_TAG = /<script src="([^"]+)"><\/script>/;

/**
 * A visualization page as the app ships it: one HTML text with its script and all
 * the script imports written into it, because a page may load nothing (see
 * VIZ_FRAME_CSP). `inputs` are the files it was made from.
 */
export async function bundleVizPage(htmlPath: string): Promise<{ html: string; inputs: string[] }> {
  const shell = await readFile(htmlPath, 'utf8');
  const entry = SCRIPT_TAG.exec(shell)?.[1];
  if (!entry) throw new Error(`${htmlPath} has no <script src="…"></script> to bundle`);
  const result = await build({
    entryPoints: [path.resolve(path.dirname(htmlPath), entry)],
    bundle: true,
    minify: true,
    format: 'iife',
    write: false,
    metafile: true,
  });
  const code = result.outputFiles[0].text;
  // Either would end the script early or hide the rest of it from the HTML parser.
  if (code.includes('<!--')) throw new Error(`${htmlPath}: its script contains "<!--"`);
  const inline = `<script>${code.replace(/<\/script/gi, '<\\/script')}</script>`;
  return {
    // A function, so a `$` in the code is not read as a replacement pattern.
    html: shell.replace(SCRIPT_TAG, () => inline),
    inputs: [htmlPath, ...Object.keys(result.metafile.inputs).map((file) => path.resolve(file))],
  };
}

/**
 * Lets the app import a built-in visualization that is written as modules:
 * `import html from './page.html?viz-page'` gives the page as one HTML text.
 */
export function vizPagePlugin(): Plugin {
  // Page → the files it was made from, as the dev server names them.
  const pages = new Map<string, Set<string>>();
  return {
    name: 'viz-page',
    enforce: 'pre',
    async load(id) {
      if (!id.endsWith(QUERY)) return null;
      const page = id.slice(0, -QUERY.length);
      const { html, inputs } = await bundleVizPage(page);
      for (const input of inputs) this.addWatchFile(input);
      pages.set(normalizePath(page), new Set(inputs.map(normalizePath)));
      return `export default ${JSON.stringify(html)};`;
    },
    // The dev server knows the page only by its HTML file: a change to a script the
    // page was bundled from has to be passed on, or the old page is served until a restart.
    hotUpdate({ file, modules }) {
      const stale = [...pages]
        .filter(([, inputs]) => inputs.has(file))
        .flatMap(([page]) => [...(this.environment.moduleGraph.getModulesByFile(page) ?? [])]);
      return stale.length ? [...new Set([...modules, ...stale])] : undefined;
    },
  };
}
