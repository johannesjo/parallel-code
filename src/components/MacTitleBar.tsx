import { Show } from 'solid-js';
import { FocusModeTaskIndicators } from './FocusModeTaskIndicators';
import { TaskBoardControls } from './TaskBoardControls';
import { WorkspaceControls } from './WorkspaceControls';

/** The row under the macOS traffic lights; `bare` leaves it empty, for the
 *  welcome screen. `onOpenTaskSwitcher` reaches the focus-mode pill strip,
 *  whose compact pill opens the Cmd+K switcher with it. */
export function MacTitleBar(props: { bare?: boolean; onOpenTaskSwitcher?: () => void }) {
  return (
    <div class="mac-titlebar-spacer">
      {/* A layer behind the controls, never their ancestor: app-region: drag
          passes to descendants and Electron lets the later of two overlapping
          regions win, so the full-width pill and board overlays would turn
          the workspace controls under them back into a window-drag handle. */}
      <div class="mac-titlebar-drag-region" data-tauri-drag-region />
      <Show when={!props.bare}>
        <WorkspaceControls />
        <FocusModeTaskIndicators onOpenTaskSwitcher={props.onOpenTaskSwitcher} />
        <TaskBoardControls />
      </Show>
    </div>
  );
}
