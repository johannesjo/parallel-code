import { setEditorCommand, store } from '../../store/store';
import { SuperProductivitySettings } from '../SuperProductivitySettings';
import { SettingsGroup, SettingsSection, SettingsText } from './settings-ui';

export function IntegrationSettings() {
  return (
    <>
      <SettingsSection title="Editor">
        <SettingsGroup>
          <SettingsText
            label="Editor command"
            value={store.editorCommand}
            onInput={setEditorCommand}
            placeholder="e.g. code, cursor, zed, subl"
            description="Opens a task's worktree folder when you click the path bar in the task."
          />
        </SettingsGroup>
      </SettingsSection>
      <SuperProductivitySettings />
    </>
  );
}
