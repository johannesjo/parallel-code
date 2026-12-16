/**
 * Task branch naming, shared by the renderer (previews) and the main process
 * (creating the branch) so the preview matches the branch that gets created.
 *
 * A project's branch setting is either a plain prefix ("task" gives
 * `task/<name>-<id>`, the original scheme) or a full pattern with
 * placeholders, for team schemes such as `session/jdoe/{date}-{name}`.
 */

const DEFAULT_BRANCH_PREFIX = 'task';
const MAX_NAME_SLUG_LEN = 72;
// Capturing, so `split` keeps the placeholders between the literal parts.
const PLACEHOLDER = /(\{(?:name|date|id)\})/;

interface BranchNameValues {
  /** Task name; slugged for `{name}`. */
  name: string;
  /** Short task id for `{id}`. */
  id: string;
  /** Creation time; its local calendar day fills `{date}` as YYYY-MM-DD. */
  date: Date;
}

/** Lowercase slug of a task name, at most 72 characters. */
function slugTaskName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, MAX_NAME_SLUG_LEN)
    .replace(/^-+|-+$/g, '');
}

function localDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** One path segment made valid for git; `fill` replaces each placeholder. */
function cleanSegment(segment: string, fill: (placeholder: string) => string): string {
  return segment
    .split(PLACEHOLDER)
    .map((part, i) =>
      i % 2 === 1 ? fill(part) : part.toLowerCase().replace(/[^a-z0-9._-]+/g, '-'),
    )
    .join('')
    .replace(/\.{2,}/g, '.')
    .replace(/-{2,}/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .replace(/(\.lock)+$/, '');
}

function cleanPath(pattern: string, fill: (placeholder: string) => string): string {
  return pattern
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .map((segment) => cleanSegment(segment, fill))
    .filter((segment) => segment.length > 0)
    .join('/');
}

/** Normalises a branch setting for storage, keeping its placeholders; blank means "task". */
export function normalizeBranchPattern(pattern: string): string {
  return cleanPath(pattern, (placeholder) => placeholder) || DEFAULT_BRANCH_PREFIX;
}

/** The branch name a new task gets from a project's branch setting. */
export function renderBranchName(pattern: string, values: BranchNameValues): string {
  const normalized = normalizeBranchPattern(pattern);
  const full = PLACEHOLDER.test(normalized) ? normalized : `${normalized}/{name}-{id}`;
  const fill = (placeholder: string): string => {
    if (placeholder === '{name}') return slugTaskName(values.name);
    if (placeholder === '{date}') return localDate(values.date);
    return values.id;
  };
  // `{name}` alone with an unusable task name leaves nothing; the id still names it.
  return cleanPath(full, fill) || values.id;
}
