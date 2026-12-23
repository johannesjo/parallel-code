import { For, Match, Show, Switch, type JSX } from 'solid-js';
import { VOICE_SPEEDS } from '../../../electron/shared/voice';
import { theme } from '../../lib/theme';
import { setVoiceSpeed, setVoiceToursEnabled, store } from '../../store/store';
import { createVoiceModel } from '../../voice/create-voice-model';
import { SettingsCard, SettingsCheckboxRow, settingsFieldStyle } from './settings-ui';

const megabytes = (bytes: number) => Math.round(bytes / 1_000_000);

const buttonStyle = {
  padding: '4px 10px',
  'border-radius': 'var(--radius-sm)',
  border: `1px solid ${theme.border}`,
  background: theme.bgElevated,
  color: theme.fg,
  'font-size': '12px',
  cursor: 'pointer',
};

function ModelRow(props: { model: ReturnType<typeof createVoiceModel> }): JSX.Element {
  const status = () => props.model.status();
  const button = (label: string, onClick: () => void) => (
    <button type="button" style={buttonStyle} onClick={onClick}>
      {label}
    </button>
  );
  return (
    <div style={{ display: 'flex', 'align-items': 'center', gap: '10px', 'min-height': '26px' }}>
      <span
        style={{ flex: '1', 'font-size': '13px', color: theme.fg }}
        role={props.model.failed() ? 'alert' : undefined}
      >
        <Switch fallback="Checking the voice…">
          <Match when={status()?.state === 'ready'}>
            Voice on this computer ({megabytes(status()?.totalBytes ?? 0)} MB)
          </Match>
          <Match when={status()?.state === 'downloading'}>
            Downloading the voice… {megabytes(status()?.downloadedBytes ?? 0)} of{' '}
            {megabytes(status()?.totalBytes ?? 0)} MB
          </Match>
          <Match when={props.model.failed()}>The download failed.</Match>
          <Match when={status()?.state === 'missing'}>
            Needs a one-time download ({megabytes(status()?.totalBytes ?? 0)} MB)
          </Match>
        </Switch>
      </span>
      <Switch>
        <Match when={status()?.state === 'ready'}>
          {button('Remove', () => void props.model.remove())}
        </Match>
        <Match when={status()?.state === 'downloading'}>
          {button('Cancel', () => void props.model.cancel())}
        </Match>
        <Match when={status()?.state === 'missing'}>
          {button(props.model.failed() ? 'Retry' : 'Download', () => void props.model.download())}
        </Match>
      </Switch>
    </div>
  );
}

/** Voice tours in Settings › AI assist: the switch, the voice download, and its speed. */
export function VoiceSettings(): JSX.Element {
  const model = createVoiceModel();
  // Off with the voice still downloaded, the row stays so the space can be freed.
  const showModel = () => {
    const state = model.status()?.state;
    return store.voiceToursEnabled || (state !== undefined && state !== 'missing');
  };
  return (
    <>
      <SettingsCheckboxRow
        label="Voice tours"
        checked={store.voiceToursEnabled}
        onChange={setVoiceToursEnabled}
        description="Tours get a Play button that narrates them like a presentation. In document and plan tours you can also hold V or the mic button to ask the guide out loud. Speech and listening run on this computer after a one-time download; your voice never leaves it. English only."
      />
      <Show when={showModel()}>
        <SettingsCard gap="8px">
          <ModelRow model={model} />
          <Show when={store.voiceToursEnabled}>
            <label
              data-setting="Speed"
              style={{ display: 'flex', 'align-items': 'center', gap: '10px' }}
            >
              <span style={{ flex: '1', 'font-size': '13px', color: theme.fg }}>Speed</span>
              <select
                value={String(store.voiceSpeed)}
                onChange={(e) => setVoiceSpeed(Number(e.currentTarget.value))}
                style={{ ...settingsFieldStyle, 'font-size': '13px', cursor: 'pointer' }}
              >
                <For each={VOICE_SPEEDS}>
                  {(speed) => <option value={String(speed)}>{speed}×</option>}
                </For>
              </select>
            </label>
          </Show>
        </SettingsCard>
      </Show>
    </>
  );
}
