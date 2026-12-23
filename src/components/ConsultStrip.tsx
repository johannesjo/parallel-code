import { For, Show, type JSX } from 'solid-js';
import { CONSULT_AGENT_LABELS, type ConsultView } from '../../electron/shared/consult';
import { cancelConsult, taskConsults } from '../store/consults';
import { errMessage, warn as logWarn } from '../lib/log';
import { theme } from '../lib/theme';

const buttonStyle: JSX.CSSProperties = {
  background: 'transparent',
  border: `1px solid ${theme.border}`,
  'border-radius': 'var(--radius-xs)',
  padding: '1px 8px',
  color: theme.fg,
  cursor: 'pointer',
  'font-family': 'inherit',
  'font-size': '11px',
};

function firstLine(text: string): string {
  return text.trim().split('\n')[0] ?? '';
}

function ConsultRow(props: { consult: ConsultView }) {
  const cancel = () =>
    void cancelConsult(props.consult.taskId, props.consult.id).catch((error: unknown) =>
      logWarn('consult', 'Cancel consult failed', { err: errMessage(error) }),
    );
  return (
    <li style={{ display: 'flex', 'flex-direction': 'column', gap: '4px' }}>
      <div style={{ display: 'flex', 'align-items': 'center', gap: '8px' }}>
        <span
          class={props.consult.state === 'running' ? 'status-dot-pulse' : undefined}
          style={{
            color: props.consult.state === 'failed' ? theme.error : theme.fgMuted,
            'flex-shrink': '0',
          }}
        >
          {CONSULT_AGENT_LABELS[props.consult.agent]} · {props.consult.state}
        </span>
        <span
          title={props.consult.question}
          style={{
            flex: '1',
            'min-width': '0',
            overflow: 'hidden',
            'text-overflow': 'ellipsis',
            'white-space': 'nowrap',
          }}
        >
          {firstLine(props.consult.question)}
        </span>
        <Show when={props.consult.state === 'running'}>
          <button type="button" style={buttonStyle} onClick={cancel}>
            Cancel
          </button>
        </Show>
      </div>
      <Show when={props.consult.state === 'failed' && props.consult.error}>
        <span style={{ color: theme.error }}>{props.consult.error}</span>
      </Show>
      <Show when={props.consult.answer}>
        {(answer) => (
          <details>
            <summary style={{ cursor: 'pointer', color: theme.fgMuted }}>Answer</summary>
            <pre
              style={{
                'white-space': 'pre-wrap',
                'max-height': '240px',
                overflow: 'auto',
                margin: '4px 0 0',
                'font-size': '11px',
              }}
            >
              {answer()}
            </pre>
          </details>
        )}
      </Show>
    </li>
  );
}

/** The consults this task's agents asked other agents; collapsed until the user opens it. */
export function ConsultStrip(props: { taskId: string }) {
  const consults = () => taskConsults(props.taskId);
  const running = () => consults().filter((c) => c.state === 'running').length;
  return (
    <Show when={consults().length > 0}>
      <details
        style={{
          'border-bottom': `1px solid ${theme.border}`,
          padding: '4px 12px',
          'font-size': '11px',
          color: theme.fg,
        }}
      >
        <summary style={{ cursor: 'pointer' }}>
          Consults: {running()} running, {consults().length - running()} finished
        </summary>
        <ul
          style={{
            'list-style': 'none',
            margin: '6px 0 2px',
            padding: '0',
            display: 'flex',
            'flex-direction': 'column',
            gap: '6px',
          }}
        >
          <For each={consults()}>{(consult) => <ConsultRow consult={consult} />}</For>
        </ul>
      </details>
    </Show>
  );
}
