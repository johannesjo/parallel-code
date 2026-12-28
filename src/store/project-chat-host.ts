// Project chat's terminal has one owner: the ProjectChatHost in the app root.
// Plan's and the project page's chat panes only offer it a slot; the host
// renders the terminal into that slot or, with "Keep Project chat running",
// into an off-screen holder, or nowhere. One owner means two copies can never mount the same session;
// moving between them remounts the terminal, which re-attaches to the running
// session as leaving Plan and coming back does. With the setting on, the
// keeper below also starts the session at launch and restarts it when it exits.

import { createEffect, createRoot, createSignal, on } from 'solid-js';
import { kanbanAgentTaskId } from '../../electron/shared/project-page-agents';
import { planRestart, type ProjectChatRun } from '../lib/project-chat-restart';
import { isAgentSuspended } from './agent-suspend';
import { restartAgent } from './agents';
import { store } from './core';
import { projectChatSettingOn } from '../lib/project-chat';
import { projectChatSettings } from './project-chat';
import { isPlannableProject } from './projects';

const [slots, setSlots] = createSignal<ReadonlyMap<string, HTMLElement>>(new Map());

/** A chat pane (on Plan or the project page) offers the host a place for the terminal; the returned function takes it back. */
export function offerProjectChatSlot(projectId: string, el: HTMLElement): () => void {
  setSlots((current) => new Map(current).set(projectId, el));
  return () =>
    setSlots((current) => {
      // A newer pane may have offered its own slot meanwhile.
      if (current.get(projectId) !== el) return current;
      const next = new Map(current);
      next.delete(projectId);
      return next;
    });
}

export function projectChatSlot(projectId: string): HTMLElement | undefined {
  return slots().get(projectId);
}

/** Chats the user is unlinking, whose task still exists until their session has ended. */
const [ending, setEnding] = createSignal<ReadonlySet<string>>(new Set());

/** Takes the project's chat off the host, so nothing starts or prompts it, until the returned function is called. */
export function markProjectChatEnding(projectId: string): () => void {
  setEnding((current) => new Set(current).add(projectId));
  return () => setEnding((current) => new Set([...current].filter((id) => id !== projectId)));
}

export function projectChatEnding(projectId: string): boolean {
  return ending().has(projectId);
}

/**
 * Kept running: the setting is on, its default, and Project chat was opened in
 * this project once, which created its task. Without that, a default that is on
 * would start a paid session for every project at launch.
 */
export function projectChatKeptRunning(projectId: string): boolean {
  return (
    projectChatSettingOn(projectChatSettings(projectId), 'keepRunning') &&
    isPlannableProject(projectId) &&
    !projectChatEnding(projectId) &&
    !!store.tasks[kanbanAgentTaskId(projectId)]
  );
}

/** The projects whose Project chat terminal the host renders: shown in a pane, or kept running. */
export function hostedProjectChatIds(): string[] {
  const offered = slots();
  return store.projects
    .filter((p) => offered.has(p.id) || projectChatKeptRunning(p.id))
    .map((p) => p.id);
}

interface Kept {
  /** Restarts in a row; a long run starts the backoff over. */
  attempts: number;
  run?: ProjectChatRun & { generation: number };
  timer?: ReturnType<typeof setTimeout>;
  /** The session generation the pending timer restarts. */
  timerFor?: number;
}

/**
 * For projects that keep Project chat running, whose task the host mounts so the
 * CLI starts: restarts its session after an exit, with a backoff. Returns the
 * stop function.
 */
export function startProjectChatKeeper(): () => void {
  const kept = new Map<string, Kept>();
  const dispose = createRoot((disposeRoot) => {
    createEffect(
      on(
        () =>
          store.projects
            .filter((p) => projectChatKeptRunning(p.id))
            .map((p) => {
              const agentId = store.tasks[kanbanAgentTaskId(p.id)]?.agentIds[0];
              const agent = agentId ? store.agents[agentId] : undefined;
              return {
                projectId: p.id,
                agentId,
                status: agent?.status,
                generation: agent?.generation,
                resumed: agent?.resumed === true,
                suspended: isAgentSuspended(agent),
              };
            }),
        (sessions) => {
          const now = Date.now();
          const present = new Set<string>();
          for (const session of sessions) {
            present.add(session.projectId);
            let state = kept.get(session.projectId);
            if (!state) {
              state = { attempts: 0 };
              kept.set(session.projectId, state);
            }
            const { agentId, generation } = session;
            if (!agentId || generation === undefined) continue;
            if (session.status === 'running') {
              // A new session: how it started decides how it restarts.
              if (state.run?.generation !== generation)
                state.run = { generation, startedAt: now, resumed: session.resumed };
              // Started meanwhile (by the user, or a failed resume's own retry): the
              // planned restart is moot, and this session's exit plans its own.
              clearTimeout(state.timer);
              state.timer = undefined;
              continue;
            }
            // A suspended session waits for the user's Resume.
            if (session.suspended) continue;
            // One restart per exit. A newer session can exit before the restart planned
            // for an older one fires; that restart would find the generation changed and
            // give up, so the newer exit plans in its place.
            if (state.timer) {
              if (state.timerFor === generation) continue;
              clearTimeout(state.timer);
            }
            const run =
              state.run?.generation === generation
                ? state.run
                : { generation, startedAt: now, resumed: session.resumed };
            const plan = planRestart(state.attempts, run, now);
            state.attempts = plan.attempts;
            const keep = state;
            keep.timerFor = generation;
            keep.timer = setTimeout(() => {
              keep.timer = undefined;
              const agent = store.agents[agentId];
              // Restarted meanwhile (by the user, or a failed resume's own retry), or let go.
              if (
                !projectChatKeptRunning(session.projectId) ||
                agent?.status !== 'exited' ||
                agent.generation !== generation ||
                isAgentSuspended(agent)
              )
                return;
              restartAgent(agentId, plan.resume);
            }, plan.delayMs);
          }
          for (const [projectId, state] of kept) {
            if (present.has(projectId)) continue;
            // Turned off: no more restarts; the session itself is left alone.
            clearTimeout(state.timer);
            kept.delete(projectId);
          }
        },
      ),
    );
    return disposeRoot;
  });
  return () => {
    dispose();
    for (const state of kept.values()) clearTimeout(state.timer);
    kept.clear();
  };
}

/** Test seam: forgets offered slots. */
export function resetProjectChatHostState(): void {
  setSlots(new Map());
}
