import { setDocumentWorkspacesEnabled, store } from '../../store/store';
import { SettingsCheckboxRow, SettingsGroup, SettingsSection } from './settings-ui';

export function ExperimentalSettings() {
  return (
    <SettingsSection
      title="Experimental features"
      description="Still being worked on: they can change or break between versions."
    >
      <SettingsGroup>
        <SettingsCheckboxRow
          label="Document workspaces"
          checked={store.documentWorkspacesEnabled}
          onChange={setDocumentWorkspacesEnabled}
          description="Open Markdown and HTML files as documents, listed under Documents in the sidebar. Select a passage, send the same instruction to one or more agents, compare their proposals side by side and accept one as a single commit."
        />
      </SettingsGroup>
    </SettingsSection>
  );
}
