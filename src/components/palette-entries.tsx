import { Show, createSignal } from 'solid-js';
import { detectThemeTone } from '../lib/custom-theme';
import { LOOK_PRESETS } from '../lib/look';
import type { SwitcherItem } from '../lib/task-switcher';
import { withoutViewTransition } from '../lib/viewTransition';
import { boardChatProjects } from '../store/board-chat';
import { openProjectChat } from '../store/project-chat';
import { boardShown } from '../store/project-pages';
import { toggleVisualizations } from '../store/visualizations';
import {
  isProjectMissing,
  openSettingsTab,
  setPendingAction,
  showTheme,
  store,
} from '../store/store';
import { taskProjectFilter } from '../store/task-project-filter';
import type { Project, SettingsTab, Task } from '../store/types';
import { openTask } from '../store/task-state';
import {
  closeProjectChatSettings,
  projectChatSettingsOpen,
} from '../store/project-chat-settings-dialog';
import { openBeside } from './board/TaskStatus';
import type { MenuAction, MoreMenuItem } from './chat/MoreMenu';
import { CloudHandoffDialog } from './CloudHandoffDialog';
import { ConnectPhoneModal } from './ConnectPhoneModal';
import { EditProjectDialog } from './EditProjectDialog';
import { projectMenuItems } from './project-menu';
import { RemoveProjectConfirm } from './RemoveProjectConfirm';
import { SETTINGS_TABS } from './SettingsDialog';
import { taskMenuItems } from './task-context-menu';

const [handingOffId, setHandingOffId] = createSignal<string>();
const [editingProject, setEditingProject] = createSignal<Project | null>(null);
const [removingId, setRemovingId] = createSignal<string | null>(null);
const [connectingPhone, setConnectingPhone] = createSignal(false);

/** Beside the board while that is open, as a click on its card shows it. */
function showTask(task: Task): void {
  if (boardShown()) openBeside(task);
  else openTask(task);
}

/**
 * A menu's entries as palette rows, those of a submenu under its name too. What
 * the menu greys out is left out, and so is what a shortcut action already does.
 */
function menuEntries(
  kind: string,
  items: MoreMenuItem[],
  detail: string,
  nameOf = (label: string) => label,
): SwitcherItem[] {
  const entry = (label: string, item: MenuAction, keywords = item.keywords) => ({
    id: `${kind}:${label}`,
    name: nameOf(label),
    detail,
    keywords,
    run: item.run,
  });
  return items
    .filter((item) => !item.disabled && !item.action)
    .flatMap((item) =>
      item.children
        ? item.children
            .filter((choice) => !choice.disabled)
            .map((choice) => entry(`${item.label}: ${choice.label}`, choice, item.keywords))
        : [entry(item.label, item)],
    );
}

function taskEntries(task: Task): SwitcherItem[] {
  const items = taskMenuItems(task, {
    open: () => showTask(task),
    confirmClose: () => setPendingAction({ type: 'close', taskId: task.id }),
    confirmCloudHandoff: () => setHandingOffId(task.id),
  });
  return menuEntries('task', items, task.name);
}

/** The project in context: of the page or plan on screen, the selected one, or the active task's. */
function currentProject(): Project | undefined {
  const { activeTaskId } = store;
  const ids = [
    store.libraryProjectId,
    store.githubIssuesProjectId,
    store.kanbanProjectId,
    taskProjectFilter(),
    activeTaskId ? store.tasks[activeTaskId]?.projectId : null,
  ];
  const id = ids.find((candidate) => store.projects.some((p) => p.id === candidate));
  return store.projects.find((p) => p.id === id);
}

function projectEntries(project: Project): SwitcherItem[] {
  const items = projectMenuItems(project, isProjectMissing(project.id), {
    editSettings: setEditingProject,
    remove: setRemovingId,
  });
  return menuEntries('project', items, project.name, (label) =>
    /project/i.test(label) ? label : `Project: ${label}`,
  );
}

function chatEntry(project: Project): SwitcherItem {
  return {
    id: `chat:${project.id}`,
    name: `Chat: ${project.name}`,
    detail: '',
    keywords: 'project chat',
    // Opens Plan at once, as the project's menu does.
    run: () =>
      withoutViewTransition(() => {
        // They lie over Plan, the chat would open behind them.
        toggleVisualizations(false);
        openProjectChat(project.id);
      }),
  };
}

/**
 * The Project chats of the favorite projects, which the palette lists before all
 * else. Found by the project's name only: matching "chat" too would put them
 * before a task of that name.
 */
export function favoriteChatEntries(): SwitcherItem[] {
  return boardChatProjects()
    .filter((project) => project.favorite)
    .map((project) => ({ ...chatEntry(project), name: project.name, keywords: undefined }));
}

/** What each tab holds, in the words people look for it by. */
const TAB_KEYWORDS: Record<SettingsTab, string> = {
  general: 'preferences notifications updates performance logging',
  appearance: 'theme dark light mode sidebar usage',
  terminal: 'font prompt screen reader',
  agents: 'permissions docker environment custom',
  orchestration: 'mcp sub-tasks consult',
  tasks: 'names review merge babysit pull requests',
  cards: 'bar pin',
  questions: 'model provider voice',
  integrations: 'editor super productivity',
  experimental: 'documents workspaces',
};

function settingsEntries(): SwitcherItem[] {
  return SETTINGS_TABS.map((tab) => ({
    id: `settings:${tab.id}`,
    name: `Settings: ${tab.label}`,
    detail: '',
    keywords: TAB_KEYWORDS[tab.id],
    run: () => openSettingsTab(tab.id),
  }));
}

/** Every theme of the picker in Settings, own ones last. */
function themeEntries(): SwitcherItem[] {
  const presets = LOOK_PRESETS.map(({ id, label, tone }) => ({
    id,
    label,
    tone,
    preset: id,
    customId: null,
  }));
  const own = Object.values(store.customThemes).map((custom) => {
    const tone = detectThemeTone(custom.vars);
    const preset = tone === 'light' ? store.lightThemePreset : store.darkThemePreset;
    return { id: `own:${custom.id}`, label: custom.name, tone, preset, customId: custom.id };
  });
  return [...presets, ...own].map(({ id, label, tone, preset, customId }) => {
    const current =
      customId === store.activeCustomThemeId && (customId || preset === store.themePreset);
    return {
      id: `theme:${id}`,
      name: `Theme: ${label}`,
      detail: current ? 'Current' : '',
      keywords: `${tone} mode look color`,
      run: () => showTheme(tone, preset, customId),
    };
  });
}

/**
 * What the command palette finds beside the shortcut actions: the menus of
 * `task`, the one on screen, and of the current project, the themes, the
 * Settings pages, connecting a phone and every Project chat. Built from the lists those places use.
 */
export function paletteEntries(task: Task | undefined): SwitcherItem[] {
  const project = currentProject();
  // Decides among equally good matches: "light" lists the themes before the Appearance
  // tab, "settings" the app's tabs before the project's settings.
  return [
    ...(task ? taskEntries(task) : []),
    ...themeEntries(),
    ...settingsEntries(),
    {
      id: 'phone',
      name: 'Connect phone',
      detail: '',
      keywords: 'mobile remote access qr',
      run: () => setConnectingPhone(true),
    },
    ...(project ? projectEntries(project) : []),
    ...boardChatProjects().map(chatEntry),
  ];
}

/** Closes whichever of the `PaletteDialogs` is open. */
export function closePaletteDialogs(): void {
  setHandingOffId(undefined);
  setEditingProject(null);
  setRemovingId(null);
  setConnectingPhone(false);
}

/**
 * The dialogs of palette entries, and Project chat's settings. Hosted by the app: the rows,
 * the sidebar and the menus that open them need not stay on screen.
 */
export function PaletteDialogs() {
  return (
    <>
      <Show when={store.tasks[handingOffId() ?? '']}>
        {(task) => (
          <CloudHandoffDialog
            open
            task={task()}
            showTask={() => showTask(task())}
            onDone={() => setHandingOffId(undefined)}
          />
        )}
      </Show>
      <EditProjectDialog project={editingProject()} onClose={() => setEditingProject(null)} />
      <EditProjectDialog
        project={store.projects.find((p) => p.id === projectChatSettingsOpen()) ?? null}
        openOn="chat"
        onClose={closeProjectChatSettings}
      />
      <RemoveProjectConfirm projectId={removingId()} onDone={() => setRemovingId(null)} />
      <ConnectPhoneModal open={connectingPhone()} onClose={() => setConnectingPhone(false)} />
    </>
  );
}
