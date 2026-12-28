import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { Show, batch, createSignal, onCleanup, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import { produce } from 'solid-js/store';
import { setStore } from '../store/core';
import { markProjectChatEnding, resetProjectChatHostState } from '../store/project-chat-host';
import type { Project, Task } from '../store/types';
import { ProjectChatHost, ProjectChatSlot } from './ProjectChatHost';

const counts = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }));
/** Project whose chat throws while it renders; backed by a signal below. */
const broken = vi.hoisted(() => ({ projectId: (): string | null => null }));
vi.mock('../lib/ipc', () => ({ invoke: vi.fn(), Channel: vi.fn() }));
vi.mock('./HiddenAgentPane', () => ({
  HiddenAgentPane: (props: { visible: boolean; beforePrompt?: JSX.Element }) => {
    counts.mounts++;
    onCleanup(() => counts.unmounts++);
    return (
      <div class="chat-pane" data-visible={String(props.visible)}>
        <button type="button">Agent chip</button>
        {props.beforePrompt}
      </div>
    );
  },
}));
vi.mock('./ProjectChatTray', () => ({
  ProjectChatTray: (props: { projectId: string }) => {
    const content = () => {
      if (broken.projectId() === props.projectId) throw new Error('Unreadable report');
      return undefined;
    };
    return <p class="chat-tray">{content()}</p>;
  },
}));
vi.mock('./GitHubAgentPane', () => ({ AgentPaneFallback: () => <p>Starting the agent…</p> }));
vi.mock('../store/projects', async () => {
  const { store } = await import('../store/core');
  return { isPlannableProject: (id: string) => store.projects.some((p) => p.id === id) };
});
vi.mock('../store/project-chat', async () => {
  const { store } = await import('../store/core');
  return {
    projectChatSettings: (id: string) => store.projects.find((p) => p.id === id)?.projectChat ?? {},
  };
});

const project = (keepRunning: boolean): Project => ({
  id: 'proj',
  name: 'Acme',
  path: '/repo',
  color: '#fff',
  ...(!keepRunning && { projectChat: { keepRunning: false } }),
});

/** The task Project chat creates when it is first opened; a project is kept running only once it exists. */
const openChatTask = () =>
  setStore('tasks', 'kanban-agent-proj', {
    id: 'kanban-agent-proj',
    name: 'Acme',
    projectId: 'proj',
    gitIsolation: 'none',
    branchName: '',
    worktreePath: '/repo',
    agentIds: [],
    shellAgentIds: [],
    notes: '',
    lastPrompt: '',
  } as Task);

let host: HTMLDivElement;
let dispose: (() => void) | undefined;
const [planOpen, setPlanOpen] = createSignal(false);
const onPlanKeyDown = vi.fn();

function mount() {
  dispose = render(
    () => (
      <>
        <ProjectChatHost focused />
        <Show when={planOpen()}>
          <div class="plan" onKeyDown={onPlanKeyDown}>
            <ProjectChatSlot projectId="proj" />
          </div>
        </Show>
      </>
    ),
    host,
  );
}

const pane = () => host.querySelector<HTMLElement>('.chat-pane');
const inPlan = () => host.querySelector('.plan .project-chat-slot .chat-pane') !== null;
const inHolder = () => host.querySelector('.project-chat-holder .chat-pane') !== null;

beforeEach(() => {
  counts.mounts = 0;
  counts.unmounts = 0;
  onPlanKeyDown.mockReset();
  setPlanOpen(false);
  host = document.createElement('div');
  document.body.appendChild(host);
  setStore(
    produce((s) => {
      s.projects = [project(true)];
      s.tasks = {};
    }),
  );
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  host.remove();
  resetProjectChatHostState();
});

describe('ProjectChatHost', () => {
  it('removes a chat being unlinked instead of moving it off screen, which would resume it', () => {
    openChatTask();
    setPlanOpen(true);
    mount();
    expect(inPlan()).toBe(true);
    const mounts = counts.mounts;

    batch(() => {
      onTestFinished(markProjectChatEnding('proj'));
      setPlanOpen(false);
    });
    expect(pane()).toBeNull();
    expect(counts.mounts).toBe(mounts);
  });

  it("shows a chat's crash in its own place and keeps the other chats running", () => {
    const [brokenProject, setBrokenProject] = createSignal<string | null>(null);
    broken.projectId = brokenProject;
    openChatTask();
    setStore('projects', [project(true), { ...project(true), id: 'other', path: '/other' }]);
    setStore('tasks', 'kanban-agent-other', { id: 'kanban-agent-other' } as Task);
    setPlanOpen(true);
    mount();
    expect(inPlan() && inHolder()).toBe(true);
    const unmounts = counts.unmounts;

    setBrokenProject('proj');
    expect(host.querySelector('.plan')?.textContent).toContain('Unreadable report');
    expect(counts.unmounts).toBe(unmounts + 1);
    expect(inHolder()).toBe(true);

    setBrokenProject(null);
    [...host.querySelectorAll<HTMLButtonElement>('.plan button')]
      .find((el) => el.textContent?.trim() === 'Retry')
      ?.click();
    expect(inPlan()).toBe(true);
  });

  it('renders nothing for a project Plan does not show and nothing keeps running', () => {
    // Keep running is on by default, but Project chat was never opened here.
    mount();
    expect(pane()).toBeNull();
    openChatTask();
    expect(inHolder()).toBe(true);
    setStore('projects', [project(false)]);
    expect(pane()).toBeNull();
  });

  it('renders Project chat into the place Plan offers, on screen', () => {
    setPlanOpen(true);
    mount();
    expect(inPlan()).toBe(true);
    expect(pane()?.dataset.visible).toBe('true');
    expect(host.querySelector('.chat-tray')).not.toBeNull();
    setPlanOpen(false);
    expect(pane()).toBeNull();
    expect(counts.unmounts).toBe(1);
  });

  it('keeps a kept-running chat mounted off screen, remounting it as it moves', () => {
    openChatTask();
    mount();
    expect(inHolder()).toBe(true);
    expect(pane()?.dataset.visible).toBe('false');
    expect(pane()?.closest('[inert]')).not.toBeNull();
    setPlanOpen(true);
    expect(inPlan()).toBe(true);
    expect(inHolder()).toBe(false);
    expect(pane()?.dataset.visible).toBe('true');
    expect(pane()?.closest('[inert]')).toBeNull();
    setPlanOpen(false);
    expect(inHolder()).toBe(true);
    // One terminal at a time: each move ends the old mount first.
    expect(counts).toEqual({ mounts: 3, unmounts: 2 });
  });

  it('lets go of the off-screen chat once the setting is off', () => {
    openChatTask();
    mount();
    expect(inHolder()).toBe(true);
    setStore('projects', 0, { projectChat: { keepRunning: false } });
    expect(pane()).toBeNull();
    expect(counts.unmounts).toBe(1);
  });

  it("lets the chat's events bubble through Plan's own handlers", () => {
    setPlanOpen(true);
    mount();
    const chip = host.querySelector('.chat-pane button');
    chip?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(onPlanKeyDown).toHaveBeenCalledTimes(1);
  });
});
