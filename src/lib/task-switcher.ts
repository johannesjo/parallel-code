export interface SwitcherItem {
  id: string;
  name: string;
  /** Secondary text beside the name: a task's project and branch, or the task an action acts on. */
  detail: string;
  /** An action's key combo, shown but not searched: "ctrl" would match nearly everything. */
  shortcut?: string;
  /** Hidden extra search words, e.g. "merge" for Finish task. */
  keywords?: string;
  /** What choosing it does, for an entry that is no shortcut action. */
  run?: () => void;
}

/** Whether the detail is searched too; an action's target task is not, or
 *  typing the active task's name would also list every action for it. */
export interface FilterOptions {
  searchDetail?: boolean;
}

/**
 * Items whose name, detail or keywords contain every whitespace-separated word
 * of the query, case-insensitively. Plain substring words keep matches
 * predictable: "api fix" finds "Fix login" in project "api". A name typed to its
 * end ranks first, so "obsidian" never picks "Theme: Obsidian Light"; then names
 * and keywords with every word in full, so "pr" finds a pull request before
 * "Project page"; then names starting with the query, then items where every
 * word starts a word, as in VS Code and Raycast. Ties keep their original order.
 */
export function filterSwitcherItems(
  items: SwitcherItem[],
  query: string,
  options: FilterOptions = {},
): SwitcherItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return items;
  const searchDetail = options.searchDetail ?? true;
  return items
    .map((item) => {
      const haystack = [item.name, searchDetail ? item.detail : '', item.keywords ?? '']
        .join(' ')
        .toLowerCase();
      return { item, haystack };
    })
    .filter(({ haystack }) => words.every((word) => haystack.includes(word)))
    .map(({ item, haystack }) => ({ item, rank: matchRank(item, haystack, words) }))
    .sort((a, b) => a.rank - b.rank)
    .map(({ item }) => item);
}

function matchRank(item: SwitcherItem, haystack: string, words: string[]): number {
  const name = item.name.toLowerCase();
  const query = words.join(' ');
  // A category before the name does not count, as in "Project: Plan".
  if (name === query || name.endsWith(`: ${query}`)) return 0;
  const leads = name.startsWith(query) || name.includes(`: ${query}`);
  const own = textWords(`${name} ${item.keywords ?? ''}`);
  if (words.every((word) => own.includes(word))) return leads ? 1 : 2;
  if (leads) return 3;
  const starts = textWords(haystack);
  return words.every((word) => starts.some((start) => start.startsWith(word))) ? 4 : 5;
}

function textWords(text: string): string[] {
  return text.split(/[^a-z0-9]+/);
}

/** A leading ">" narrows the switcher to actions, as in VS Code's quick open. */
export function parseSwitcherQuery(query: string): { actionsOnly: boolean; text: string } {
  const trimmed = query.trimStart();
  return trimmed.startsWith('>')
    ? { actionsOnly: true, text: trimmed.slice(1) }
    : { actionsOnly: false, text: query };
}
