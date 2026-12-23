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
            keywords="ide vs code cursor zed"
            value={store.editorCommand}
            onInput={setEditorCommand}
            placeholder="e.g. code, cursor, zed, subl"
            description="Opens a task's folder when you click its branch name. Without a command, the folder opens in the file manager."
          />
        </SettingsGroup>
      </SettingsSection>
      <SuperProductivitySettings />
    </>
  );
}
