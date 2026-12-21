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
  /** Task report batches go to Project chat by themselves instead of waiting, staged; on unless `false`. */
  autoSendReports?: boolean;
  /** Its session starts with the app and is restarted after it exits; on unless `false`. */
  keepRunning?: boolean;
  /** Tasks it creates wait as cards until the user starts them; on unless `false`. */
  confirmTasks?: boolean;
  /** It answers a question that ends a task's turn when the answer is routine, and says so; off unless `true`. */
  answerTaskQuestions?: boolean;
  /** Babysit turns on by itself for pull requests of the tasks it created; on unless `false`. */
  babysitTasks?: boolean;
  /** The user hid the tray's offer to send task reports automatically. */
  autoSendHintHidden?: boolean;
  /** The user hid the tray's offer to keep Project chat running. */
  keepRunningHintHidden?: boolean;
  /** The user hid the tray's offer to confirm tasks before they start. */
  confirmTasksHintHidden?: boolean;
}

export type ProjectChatSetting = keyof ProjectChatSettings;

const DEFAULTS: Readonly<Record<ProjectChatSetting, boolean>> = {
  closed: false,
  // A coordinator that only hears of a finished task when the user forwards it
  // cannot keep track, so reports go to it and it stays up. A setting saved
  // before these defaults read `true` and so reads the same now.
  autoSendReports: true,
  keepRunning: true,
  // Project chat can start paid tasks on a phone message or a schedule, so it asks first.
  confirmTasks: true,
  // Answering for the user is a judgement call it makes unseen, so the user opts in.
  answerTaskQuestions: false,
  // It works through the user's own pull requests, and merging stays with the user.
  babysitTasks: true,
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
