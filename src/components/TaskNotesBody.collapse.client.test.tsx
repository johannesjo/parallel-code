import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Task } from '../store/types';
import { createUnderstandingTour } from '../lib/create-understanding-tour';
import { collapseStoreMock } from './test-helpers/collapse-store-mock';
import { TaskNotesBody } from './TaskNotesBody';

// The shared mock mirrors the real accessors over a real Solid store (owned
// by ./test-helpers/collapse-store-mock, one instance per test file) so a
// toggle click round-trips through panelUserSize reactively, exactly like
// ui.ts does.
vi.mock('../store/store', async () => {
  const { collapseStoreMock } = await import('./test-helpers/collapse-store-mock');
  return {
    store: { showPlans: true, focusMode: false, taskSplitMode: {} as Record<string, boolean> },
    updateTaskNotes: vi.fn(),
    setTaskFocusedPanel: vi.fn(),
    sendPrompt: vi.fn(),
    isAgentAskingQuestion: () => false,
    isPanelFocused: () => false,
    registerFocusFn: vi.fn(),
    unregisterFocusFn: vi.fn(),
    panelUserSize: collapseStoreMock.panelUserSize,
    setPanelUserSize: collapseStoreMock.setPanelUserSize,
    isTaskSectionCollapsed: collapseStoreMock.isTaskSectionCollapsed,
    setTaskSectionCollapsed: collapseStoreMock.setTaskSectionCollapsed,
  };
});

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
  collapseStoreMock.reset();
});

const task: Task = {
  id: 'task-1',
  name: 'Task',
  projectId: 'project-1',
  branchName: 'task/plan',
  worktreePath: '/tmp/task',
  agentIds: [],
  shellAgentIds: [],
  notes: '',
  lastPrompt: '',
  gitIsolation: 'worktree',
  planContent: '# Plan',
  planFileName: 'plan.md',
};

/** `editorClosed` feeds the pane's `collapsed` prop: the side column's action-bar
 *  rest for a task without notes, which is not the user's section collapse. */
function renderNotes(notesTask: Task, editorClosed = false) {
  const container = document.createElement('div');
  document.body.append(container);
  disposers.push(
    render(
      () => (
        <TaskNotesBody
          task={notesTask}
          agentId="agent-1"
          onPlanFullscreen={() => undefined}
          understanding={createUnderstandingTour()}
          planTour={createUnderstandingTour()}
          onPlanTour={() => undefined}
          areaQuestion=""
          onAreaTour={() => undefined}
          collapsed={editorClosed}
          onOpenChange={() => undefined}
        />
      ),
      container,
    ),
  );
  const toggle = container.querySelector<HTMLButtonElement>('[aria-controls="task-1-notes-body"]');
  if (!toggle) throw new Error('collapse toggle not rendered');
  return { container, toggle };
}

describe('TaskNotesBody collapse', () => {
  it('hides the body in place and parks the state in panelUserSize when collapsed', () => {
    const { container, toggle } = renderNotes(task);

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-label')).toBe('Hide notes');
    expect(toggle.tagName).toBe('BUTTON');
    expect(toggle.getAttribute('type')).toBe('button');
    expect(container.querySelector('textarea')).not.toBeNull();
    expect(container.querySelector('.notes-tour-footer')).not.toBeNull();
    // Expanded, the wrapper is layout-transparent: editor and footer behave as
    // direct children of the section root.
    expect((container.querySelector('#task-1-notes-body') as HTMLElement).style.display).toBe(
      'contents',
    );
    expect(collapseStoreMock.panelUserSize['task:task-1:collapsed:notes']).toBeUndefined();

    toggle.click();

    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toBe('Show notes');
    // The body stays mounted (its DOM state and the aria-controls target
    // survive the toggle) but contributes no layout.
    const body = container.querySelector('#task-1-notes-body');
    expect(body).not.toBeNull();
    expect((body as HTMLElement).style.display).toBe('none');
    expect(container.querySelector('textarea')).not.toBeNull();
    // The sticky tour footer hides with the body: it lives inside the same
    // wrapper, so it cannot paint over the header row while collapsed.
    expect(container.querySelector('.notes-tour-footer')).not.toBeNull();
    expect(container.querySelector('.notes-tour-footer')?.closest('#task-1-notes-body')).toBe(body);
    expect(collapseStoreMock.panelUserSize['task:task-1:collapsed:notes']).toBe(1);
    // Only the heading row remains, with its summary.
    expect(container.querySelector('.task-pane-heading')?.textContent).toContain('Notes');
    expect((container.firstElementChild as HTMLElement).style.minHeight).toBe('');
  });

  it('restores the body in its old position and deletes the key when expanded', () => {
    const { container, toggle } = renderNotes(task);
    toggle.click();
    toggle.click();

    const textarea = container.querySelector('textarea');
    expect(textarea).not.toBeNull();
    // The editor sits directly under the heading row again, footer after it.
    expect(textarea?.closest('#task-1-notes-body')).not.toBeNull();
    expect(
      textarea
        ?.closest('#task-1-notes-body')
        ?.previousElementSibling?.classList.contains('task-pane-heading'),
    ).toBe(true);
    expect(container.querySelector('.notes-tour-footer')).not.toBeNull();
    // The footer lives in the same wrapper as the editor, expanded or not.
    expect(
      container.querySelector('.notes-tour-footer')?.closest('#task-1-notes-body'),
    ).not.toBeNull();
    expect(collapseStoreMock.panelUserSize['task:task-1:collapsed:notes']).toBeUndefined();
  });

  it('keeps the pane floor at the heading row while collapsed and the full pane when not', () => {
    const { container, toggle } = renderNotes({ ...task, planContent: undefined });

    // The full pane is the editor plus the tour bar, which is always there.
    expect((container.firstElementChild as HTMLElement).style.minHeight).toBe('131px');
    toggle.click();
    expect((container.firstElementChild as HTMLElement).style.minHeight).toBe('');
    toggle.click();
    expect((container.firstElementChild as HTMLElement).style.minHeight).toBe('131px');
  });

  it('shows only the heading over the action bar of a task without notes, and expands back onto it', () => {
    // The pane's `collapsed` prop folds it to its action bar in the split side
    // column of a task without notes. A section the user collapsed earlier
    // stays collapsed over it, and expanding lands on that bar, not the editor.
    collapseStoreMock.setPanelUserSize('task:task-1:collapsed:notes', 1);
    const { container, toggle } = renderNotes({ ...task, planContent: undefined }, true);
    const pane = container.firstElementChild as HTMLElement;
    const body = () => container.querySelector('#task-1-notes-body') as HTMLElement;

    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(body().style.display).toBe('none');
    expect(container.querySelector('.notes-tour-footer')).not.toBeNull();
    expect(pane.style.minHeight).toBe('');

    toggle.click();

    expect(container.querySelector('.task-pane-heading')).toBeNull();
    expect(body().style.display).toBe('contents');
    expect(container.querySelector('textarea')).toBeNull();
    expect(container.querySelector('.notes-tour-footer')?.textContent).toContain('Add note');
    expect(pane.style.minHeight).toBe('31px');
  });

  it('names the plan in the collapsed header so Review Plan is not lost', () => {
    const { container, toggle } = renderNotes(task);
    const heading = () => container.querySelector('.task-pane-heading')?.textContent ?? '';

    // Expanded, the footer buttons speak for themselves; no hint crowds the header.
    expect(heading()).not.toContain('available');

    toggle.click();

    expect(heading()).toContain('Plan available');
  });

  it('names the agent tour in the collapsed header when there is no plan', () => {
    const { container, toggle } = renderNotes({
      ...task,
      planContent: undefined,
      agentTour: { revision: 1, payload: { subject: 'Agent tour', gist: null, cards: [] } },
    });
    toggle.click();

    const heading = container.querySelector('.task-pane-heading')?.textContent ?? '';
    expect(heading).toContain('Tour available');
    expect(heading).not.toContain('Plan available');
  });

  it('names both when a plan and an agent tour exist', () => {
    const { container, toggle } = renderNotes({
      ...task,
      agentTour: { revision: 1, payload: { subject: 'Agent tour', gist: null, cards: [] } },
    });
    toggle.click();

    expect(container.querySelector('.task-pane-heading')?.textContent).toContain(
      'Plan & tour available',
    );
  });

  it('shows no hint in the collapsed header when neither plan nor tour exists', () => {
    const { container, toggle } = renderNotes({ ...task, planContent: undefined });
    toggle.click();

    expect(container.querySelector('.task-pane-heading')?.textContent).not.toContain('available');
  });
});
