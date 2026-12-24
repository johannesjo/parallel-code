// Which project's settings are open on their Project chat tab. Its menu, its hints and its
// conversation all lead there, so the app hosts the dialog, not one of them.

import { createSignal } from 'solid-js';

const [projectId, setProjectId] = createSignal<string>();

export const projectChatSettingsOpen = projectId;

export function openProjectChatSettings(id: string): void {
  setProjectId(id);
}

export function closeProjectChatSettings(): void {
  setProjectId(undefined);
}
