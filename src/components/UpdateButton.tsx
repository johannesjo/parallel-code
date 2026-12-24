// Sidebar-header update affordance. Stays hidden until the backend updater
// reports a newer version, then surfaces the one action that phase allows:
// download when available, restart-and-install once downloaded. While a
// download is in flight it shows percent and is non-interactive, as it is
// while the update is being installed.
//
// The detailed status (current version, manual check, "up to date", errors)
// still lives in Settings → General → Updates; this button is only the
// at-a-glance signal so an available update is discoverable without opening
// Settings.

import { Show } from 'solid-js';
import { theme } from '../lib/theme';
import { updateStatus, downloadUpdate, installUpdate } from '../store/store';
import { DownloadAltIcon, RefreshIcon } from './icons';

export function UpdateButton() {
  const phase = () => updateStatus().phase;
  const version = () => updateStatus().latestVersion;
  const visible = () => ['available', 'downloading', 'downloaded', 'installing'].includes(phase());
  const inProgress = () => phase() === 'downloading' || phase() === 'installing';

  const title = () => {
    const v = version() ? ` ${version()}` : '';
    if (phase() === 'downloading') return `Downloading update… ${updateStatus().downloadPercent}%`;
    if (phase() === 'installing') return `Installing update${v}. It runs from the next start.`;
    if (phase() === 'downloaded') return `Restart & install update${v}`;
    return `Download update${v}`;
  };

  const handleClick = () => {
    if (phase() === 'available') downloadUpdate();
    else if (phase() === 'downloaded') installUpdate();
    // 'downloading' and 'installing' — no action; the button is a progress indicator.
  };

  return (
    <Show when={visible()}>
      <button
        class="icon-btn"
        title={title()}
        aria-label={title()}
        onClick={(e) => {
          e.stopPropagation();
          handleClick();
        }}
        style={{
          // An available update is not urgent: appearing at all is the signal.
          background: 'transparent',
          border: `1px solid ${theme.border}`,
          color: inProgress() ? theme.fgMuted : theme.fg,
          cursor: inProgress() ? 'default' : 'pointer',
          'border-radius': 'var(--radius-sm)',
          padding: '4px',
          'font-size': '13px',
          'line-height': '1',
          'flex-shrink': '0',
          display: 'inline-flex',
          'align-items': 'center',
          'justify-content': 'center',
          'min-width': '24px',
        }}
      >
        <Show
          when={phase() === 'downloading'}
          fallback={phase() === 'available' ? <DownloadAltIcon /> : <RefreshIcon />}
        >
          <span style={{ 'font-size': '11px', 'font-weight': '600' }}>
            {updateStatus().downloadPercent}%
          </span>
        </Show>
      </button>
    </Show>
  );
}
