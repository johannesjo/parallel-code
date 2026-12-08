// Project chat: the Plan page's planning agent as the project's coordinator.
// Pure helpers for its saved settings; the store side is in
// `src/store/project-chat.ts`.

/**
 * A project's Project chat choices. Every one defaults to off, so only `true`
 * is stored.
 */
export interface ProjectChatSettings {
  /** The user closed Project chat on Plan; it shows again once they open it. */
  closed?: boolean;
  /** Task report batches go to Project chat by themselves instead of waiting, staged. */
  autoSendReports?: boolean;
  /** Its session starts with the app and is restarted after it exits. */
  keepRunning?: boolean;
  /** Tasks it creates wait as cards until the user starts them. */
  confirmTasks?: boolean;
}

export type ProjectChatSetting = keyof ProjectChatSettings;

const SETTINGS: readonly ProjectChatSetting[] = [
  'closed',
  'autoSendReports',
  'keepRunning',
  'confirmTasks',
];

/** Saved settings, keeping the choices that are on; undefined when none is. */
export function restoreProjectChatSettings(value: unknown): ProjectChatSettings | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const settings: ProjectChatSettings = {};
  for (const key of SETTINGS) if (raw[key] === true) settings[key] = true;
  return Object.keys(settings).length ? settings : undefined;
}

/** `settings` with one choice changed; undefined once every choice is off again. */
export function withProjectChatSetting(
  settings: ProjectChatSettings | undefined,
  key: ProjectChatSetting,
  on: boolean,
): ProjectChatSettings | undefined {
  return restoreProjectChatSettings({ ...settings, [key]: on });
}
