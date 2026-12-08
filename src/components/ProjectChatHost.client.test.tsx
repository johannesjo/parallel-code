import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Show, createSignal, onCleanup, type JSX } from 'solid-js';
import { render } from 'solid-js/web';
import { produce } from 'solid-js/store';
import { setStore } from '../store/core';
import { resetProjectChatHostState } from '../store/project-chat-host';
import type { Project } from '../store/types';
import { ProjectChatHost, ProjectChatSlot } from './ProjectChatHost';

const counts = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }));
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
vi.mock('./ProjectChatTray', () => ({ ProjectChatTray: () => <p class="chat-tray" /> }));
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
  ...(keepRunning && { projectChat: { keepRunning: true } }),
});

let host: HTMLDivElement;
let dispose: (() => void) | undefined;
const [planOpen, setPlanOpen] = createSignal(false);
const onPlanKeyDown = vi.fn();

function mount() {
  dispose = render(
    () => (
      <>
        <ProjectChatHost />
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
      s.projects = [project(false)];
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
  it('renders nothing for a project Plan does not show and nothing keeps running', () => {
    mount();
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
    setStore('projects', [project(true)]);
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
    setStore('projects', [project(true)]);
    mount();
    setStore('projects', 0, { projectChat: undefined });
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
