import { Match, Show, Switch, type JSX } from 'solid-js';
import { VOICE_SPEEDS } from '../../../electron/shared/voice';
import { setVoiceSpeed, setVoiceToursEnabled, store } from '../../store/store';
import { createVoiceModel } from '../../voice/create-voice-model';
import {
  SettingsButton,
  SettingsCheckboxRow,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
} from './settings-ui';

const SPEEDS = VOICE_SPEEDS.map((speed) => ({ value: String(speed), label: `${speed}×` }));

const megabytes = (bytes: number) => Math.round(bytes / 1_000_000);

function DownloadRow(props: { model: ReturnType<typeof createVoiceModel> }): JSX.Element {
  const status = () => props.model.status();
  const total = () => megabytes(status()?.totalBytes ?? 0);
  return (
    <SettingsRow
      label="Voice download"
      error={props.model.failed() ? 'The download failed.' : null}
      description={
        <Switch fallback="Checking…">
          <Match when={status()?.state === 'ready'}>On this computer ({total()} MB)</Match>
          <Match when={status()?.state === 'downloading'}>
            Downloading… {megabytes(status()?.downloadedBytes ?? 0)} of {total()} MB
          </Match>
          <Match when={status()?.state === 'missing'}>
            Needs a one-time download ({total()} MB)
          </Match>
        </Switch>
      }
    >
      <Switch>
        <Match when={status()?.state === 'ready'}>
          <SettingsButton onClick={() => void props.model.remove()}>Remove</SettingsButton>
        </Match>
        <Match when={status()?.state === 'downloading'}>
          <SettingsButton onClick={() => void props.model.cancel()}>Cancel</SettingsButton>
        </Match>
        <Match when={status()?.state === 'missing'}>
          <SettingsButton onClick={() => void props.model.download()}>
            {props.model.failed() ? 'Retry' : 'Download'}
          </SettingsButton>
        </Match>
      </Switch>
    </SettingsRow>
  );
}

/** Voice tours in Settings › Q&A and tours: the switch, the voice download, and its speed. */
export function VoiceSettings(): JSX.Element {
  const model = createVoiceModel();
  // Off with the voice still downloaded, the row stays so the space can be freed.
  const showModel = () => {
    const state = model.status()?.state;
    return store.voiceToursEnabled || (state !== undefined && state !== 'missing');
  };
  return (
    <SettingsSection title="Voice">
      <SettingsGroup>
        <SettingsCheckboxRow
          label="Voice tours"
          checked={store.voiceToursEnabled}
          onChange={setVoiceToursEnabled}
          description="Tours get a Play button that narrates them like a presentation. In document and plan tours you can also hold V or the mic button to ask a question out loud. Speech and listening run on this computer after a one-time download; your voice never leaves it. English only."
        />
        <Show when={showModel()}>
          <DownloadRow model={model} />
        </Show>
        <Show when={store.voiceToursEnabled}>
          <SettingsSelect
            label="Narration speed"
            value={String(store.voiceSpeed)}
            options={SPEEDS}
            onChange={(speed) => setVoiceSpeed(Number(speed))}
          />
        </Show>
      </SettingsGroup>
    </SettingsSection>
  );
}
