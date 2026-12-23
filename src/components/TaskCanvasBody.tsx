import { Show, createSignal } from 'solid-js';
import { theme } from '../lib/theme';
import { sf } from '../lib/fontScale';
import type { CanvasSelection } from '../lib/live-markdown';
import { AskAgentBar } from './AskAgentBar';
import { TaskCanvasEditor } from './TaskCanvasEditor';
import type { CanvasEditorApi, CanvasWrite } from './TaskCanvasEditor';

export interface TaskCanvasBodyProps {
  documentPath: string;
  /** The source the editor shows; see TaskCanvasEditor. */
  source: string;
  missing: boolean;
  onDirty: (dirty: boolean) => void;
  onSave: (write: CanvasWrite) => Promise<boolean>;
  editorRef: (api: CanvasEditorApi) => void;
  /** See TaskCanvasEditor. */
  saveOnClose?: () => boolean;
  /** False while the agent cannot take a prompt (asking a question, gone). */
  canSend: boolean;
  onSend: (instruction: string, selection: CanvasSelection) => Promise<boolean>;
}

/** The canvas body: the document in the editor, with a prompt attached to
 *  the selected passage for sending it to the agent. */
export function TaskCanvasBody(props: TaskCanvasBodyProps) {
  const [selection, setSelection] = createSignal<CanvasSelection | null>(null);
  const [instruction, setInstruction] = createSignal('');

  async function sendAbout(text: string, passage: CanvasSelection): Promise<boolean> {
    const sent = await props.onSend(text, passage);
    if (sent) setSelection(null);
    return sent;
  }

  return (
    <div
      style={{
        flex: '1',
        'min-height': '0',
        display: 'flex',
        'flex-direction': 'column',
        background: theme.taskPanelBg,
      }}
    >
      <Show when={props.missing}>
        <div style={{ padding: '8px', color: theme.fgMuted, 'font-size': sf(12) }}>
          {props.documentPath} is not in the worktree yet.
        </div>
      </Show>
      <Show when={!props.missing}>
        <TaskCanvasEditor
          documentPath={props.documentPath}
          source={props.source}
          onDirty={props.onDirty}
          onSave={props.onSave}
          onSelect={setSelection}
          ref={props.editorRef}
          saveOnClose={props.saveOnClose}
        />
        <Show when={selection()}>
          {(passage) => (
            <AskAgentBar
              label="Ask the agent about the selected passage"
              inputLabel="Instruction about the selected passage"
              placeholder="What should the agent do with it?"
              quote={passage().quote}
              instruction={instruction()}
              onInstruction={setInstruction}
              onDismiss={() => setSelection(null)}
              canSend={props.canSend}
              onSend={(text) => sendAbout(text, passage())}
            />
          )}
        </Show>
      </Show>
    </div>
  );
}
