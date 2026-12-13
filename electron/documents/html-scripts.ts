import { promises as fs } from 'node:fs';

/**
 * Past this a page is no document to read inline; it opens in the page viewer.
 * shortcut: whole-file read — stream the file if pages this size become common.
 */
const MAX_INSPECTED_BYTES = 64 * 1024 * 1024;
const HTML_RE = /\.html?$/i;

/**
 * Whether an HTML file runs scripts. The document view never runs them, so a
 * page its script builds would show blank there; such a page opens in the page viewer.
 */
export async function htmlNeedsScripts(filePath: string): Promise<boolean> {
  // The name may be a link; what gets read is its target, so that has to be an HTML file too.
  const real = await fs.realpath(filePath);
  if (![filePath, real].every((p) => HTML_RE.test(p)))
    throw new Error('Only HTML files can be checked for scripts');
  const stat = await fs.stat(real);
  if (!stat.isFile()) throw new Error(`${filePath} is not a file.`);
  if (stat.size > MAX_INSPECTED_BYTES) return true;
  return /<script\b/i.test(await fs.readFile(real, 'utf8'));
}
