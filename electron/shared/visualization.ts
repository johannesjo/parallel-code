/**
 * Pages for the Visualizations view, and the ones an agent offers through the
 * `visualization_save` MCP tool. An offered page is only added once the user
 * clicks Add on the task that offered it. Shared by the MCP server, the remote
 * route and the renderer, which each check the offer again. See
 * docs/visualizations.md.
 */
import { UNSAFE_TEXT } from './task-suggestion.js';

/**
 * shortcut: pages are kept in the app's state file, which is rewritten whole
 * on every save, so they stay few and small. Upgrade path: one file per page
 * in the profile folder.
 */
export const VISUALIZATION_LIMITS = {
  pages: 12,
  /** In characters, as a page is stored. */
  htmlLength: 256_000,
  nameLength: 60,
  /** A full-size page as JSON, where escaping can grow a character to six bytes. */
  payloadBytes: 2 * 1024 * 1024,
} as const;

export interface VisualizationOffer {
  name: string;
  html: string;
}

export interface VisualizationOfferResult {
  status: 'waiting';
  name: string;
  message: string;
}

/** Reads a page an agent offers; throws with a message the agent can act on. */
export function parseVisualizationOffer(value: unknown): VisualizationOffer {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('A visualization must be an object {name, html}.');
  const { name, html } = value as Record<string, unknown>;
  if (typeof name !== 'string') throw new Error('name must be a string.');
  // The name is all the user reads before adding the page, so nothing may hide in it.
  if (UNSAFE_TEXT.test(name))
    throw new Error('name must not contain control, bidi or other hidden characters.');
  const cleanName = name.replace(/\s+/g, ' ').trim();
  if (!cleanName) throw new Error('name must not be empty.');
  if (cleanName.length > VISUALIZATION_LIMITS.nameLength)
    throw new Error(`name must be at most ${VISUALIZATION_LIMITS.nameLength} characters.`);
  if (typeof html !== 'string') throw new Error('html must be a string.');
  if (!html.trim()) throw new Error('html must not be empty.');
  if (html.length > VISUALIZATION_LIMITS.htmlLength)
    throw new Error(
      `html must be at most ${VISUALIZATION_LIMITS.htmlLength} characters (about 250 KB).`,
    );
  return { name: cleanName, html };
}
