import { createMemo, createSignal, type Accessor } from 'solid-js';
import type { ThreadUpdate } from '../store/project-catch-up';
import { threadPlace, threadSections, type ThreadSection } from '../store/thread-sections';

export type ThreadRead = Accessor<ThreadUpdate>;
type Layout = ReadonlyMap<ThreadSection, readonly ThreadRead[]>;

/** Which threads stand in which group. */
function layOut(rows: readonly ThreadRead[]): Layout {
  const layout = new Map<ThreadSection, ThreadRead[]>(threadSections.map((s) => [s, []]));
  for (const row of rows) layout.get(threadPlace(row()).section)?.push(row);
  // An agent stands still until its question is answered; a failure is already over.
  layout.get('Needs you')?.sort((a, b) => asksFirst(a()) - asksFirst(b()));
  return layout;
}

const asksFirst = (row: ThreadUpdate) => (row.group === 'Decisions' ? 0 : 1);

/**
 * The groups as they are, and as they show: while `held`, a thread keeps its place and new
 * ones wait, and only what is gone leaves.
 */
export function createThreadLayout(rows: Accessor<ThreadRead[]>, held: Accessor<boolean>) {
  const live = createMemo(() => layOut(rows()));
  const shown = createMemo<Layout>((before) => {
    if (!held()) return live();
    const open = rows();
    return new Map([...before].map(([s, list]) => [s, list.filter((row) => open.includes(row))]));
  }, new Map());
  return {
    count: (section: ThreadSection) => live().get(section)?.length ?? 0,
    rows: (section: ThreadSection) => shown().get(section) ?? [],
  };
}

/**
 * Which of the open requests show in full: the first one there is, and those the user opens.
 * Once it is dealt with the next stays folded, as it would open under the pointer.
 */
export function createOpenRequests(asking: Accessor<string[]>) {
  const [chosen, setChosen] = createSignal<ReadonlyMap<string, boolean>>(new Map());
  const first = createMemo<string | undefined>((before) => {
    const ids = asking();
    return ids.length ? (before ?? ids[0]) : undefined;
  });
  const isOpen = (taskId: string) => chosen().get(taskId) ?? first() === taskId;
  return {
    isOpen,
    toggle: (taskId: string) =>
      setChosen((current) => new Map(current).set(taskId, !isOpen(taskId))),
  };
}
