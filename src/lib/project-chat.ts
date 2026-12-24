// Project chat: the Plan page's planning agent as the project's coordinator.
// Pure helpers for its saved settings; the store side is in
// `src/store/project-chat.ts`.

/**
 * A project's Project chat choices. Each is stored only when it differs from
 * its default (see DEFAULTS); read one with `projectChatSettingOn`.
 */
export interface ProjectChatSettings {
  /** The user closed Project chat on Plan; it shows again once they open it. */
  closed?: boolean;
  /** The user closed Project chat on the project page; it shows again once they open it. */
  closedOnPage?: boolean;
  /** Task report batches go to Project chat by themselves instead of waiting, staged; on unless `false`. */
  autoSendReports?: boolean;
  /** Its session starts with the app and is restarted after it exits; on unless `false`. */
  keepRunning?: boolean;
  /** Tasks it creates without the user asking wait as cards until they start them; on unless `false`. */
  confirmTasks?: boolean;
  /** It answers a question that ends a task's turn when the answer is routine, and says so; off unless `true`. */
  answerTaskQuestions?: boolean;
  /** Babysit turns on by itself for pull requests of the tasks it created; on unless `false`. */
  babysitTasks?: boolean;
  /** Codex's automatic review answers what Codex asks, in it and in the tasks it starts; off unless `true`. */
  codexAutoReview?: boolean;
  /** The user hid the tray's offer to send task reports automatically. */
  autoSendHintHidden?: boolean;
  /** The user hid the tray's offer to keep Project chat running. */
  keepRunningHintHidden?: boolean;
  /** The user hid the tray's offer to confirm tasks they did not ask for. */
  confirmTasksHintHidden?: boolean;
}

export type ProjectChatSetting = keyof ProjectChatSettings;

/**
 * What Project chat shows before the first message. It plans and delegates rather
 * than editing code itself, so a chat's usual "describe a change" would mislead.
 */
export function projectChatInvitation(projectName: string): { title: string; text: string } {
  return {
    title: projectName ? `What’s next for ${projectName}?` : 'What should this project do next?',
    text: 'Ask a question, plan a goal on the board or describe several tasks in one message.',
  };
}

const DEFAULTS: Readonly<Record<ProjectChatSetting, boolean>> = {
  closed: false,
  closedOnPage: false,
  // A coordinator that only hears of a finished task when the user forwards it
  // cannot keep track, so reports go to it and it stays up. A setting saved
  // before these defaults read `true` and so reads the same now.
  autoSendReports: true,
  keepRunning: true,
  // A task report or a schedule can have it start paid tasks while nobody watches, so it
  // asks first. What the user's own message asks for starts at once either way.
  confirmTasks: true,
  // Answering for the user is a judgement call it makes unseen, so the user opts in.
  answerTaskQuestions: false,
  // It works through the user's own pull requests, and merging stays with the user.
  babysitTasks: true,
  // It decides for the user what may leave Codex's sandbox, so the user opts in.
  codexAutoReview: false,
  autoSendHintHidden: false,
  keepRunningHintHidden: false,
  confirmTasksHintHidden: false,
};
const SETTINGS = Object.keys(DEFAULTS) as ProjectChatSetting[];

/** Whether a choice is on: saved where it differs from its default, the default otherwise. */
export function projectChatSettingOn(
  settings: ProjectChatSettings | undefined,
  key: ProjectChatSetting,
): boolean {
  return settings?.[key] ?? DEFAULTS[key];
}

/** Saved settings, keeping the choices that differ from their default; undefined when none does. */
export function restoreProjectChatSettings(value: unknown): ProjectChatSettings | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const settings: ProjectChatSettings = {};
  for (const key of SETTINGS) if (raw[key] === !DEFAULTS[key]) settings[key] = !DEFAULTS[key];
  return Object.keys(settings).length ? settings : undefined;
}

/** `settings` with one choice changed; undefined once every choice is back at its default. */
export function withProjectChatSetting(
  settings: ProjectChatSettings | undefined,
  key: ProjectChatSetting,
  on: boolean,
): ProjectChatSettings | undefined {
  return restoreProjectChatSettings({ ...settings, [key]: on });
}
