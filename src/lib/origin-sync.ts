import type { WorktreeStatus } from '../ipc/types';

/** How the task's branch compares with origin, for its branch row. */
export interface OriginSync {
  text: string;
  title: string;
  /** `attention` when origin lacks commits the branch has, or has ones it lacks. */
  tone: 'ok' | 'muted' | 'attention';
}

// The app never fetches, so origin's side is only as fresh as the last fetch or push.
const FRESHNESS = 'As of the last fetch or push.';

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function differs(status: WorktreeStatus): Omit<OriginSync, 'tone'> {
  const { ahead = 0, behind = 0 } = status.remote_divergence ?? {};
  if (ahead && behind)
    return {
      text: `↑${ahead} ↓${behind} diverged`,
      title: `${plural(ahead, 'commit')} not pushed, and ${plural(behind, 'commit')} only on origin.`,
    };
  if (ahead) return { text: `↑${ahead} unpushed`, title: `${plural(ahead, 'commit')} not pushed.` };
  if (behind)
    return {
      text: `↓${behind} behind origin`,
      title: `Origin has ${plural(behind, 'commit')} more.`,
    };
  return { text: '≠ origin', title: 'Origin is at another commit.' };
}

/** What the branch row shows about origin, or null when there is nothing to say. */
export function originSync(status: WorktreeStatus | undefined): OriginSync | null {
  const remote = status?.remote;
  if (!status || !remote) return null;
  // A branch without its own commits has nothing to push.
  if (remote === 'unpushed' && !status.has_committed_changes) return null;
  const uncommitted = status.has_uncommitted_changes
    ? ' Uncommitted changes are not on origin.'
    : '';
  const shown =
    remote === 'pushed'
      ? // Grey with uncommitted edits: origin lacks those, and the tooltip says so.
        {
          text: '✓ pushed',
          title: 'Origin has the latest commit.',
          tone: status.has_uncommitted_changes ? ('muted' as const) : ('ok' as const),
        }
      : remote === 'unpushed'
        ? { text: 'local only', title: 'Not pushed to origin yet.', tone: 'muted' as const }
        : { ...differs(status), tone: 'attention' as const };
  return { ...shown, title: `${shown.title}${uncommitted} ${FRESHNESS}` };
}
