import { For, Show, createSignal } from 'solid-js';
import { theme } from '../lib/theme';
import type { PairedPhone } from '../store/types';

interface PairedPhonesListProps {
  phones: PairedPhone[];
  onRevoke: (id: string) => Promise<void>;
}

const phoneName = (phone: PairedPhone) => phone.name ?? 'Phone';

function pairedLabel(phone: PairedPhone): string {
  const date =
    phone.pairedAt === null
      ? 'Paired before this version recorded dates'
      : `Paired ${new Date(phone.pairedAt).toLocaleString(undefined, {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        })}`;
  return phone.remembered ? date : `${date}, until the app restarts`;
}

/** Phones paired with the PIN, each with its own Revoke button. */
export function PairedPhonesList(props: PairedPhonesListProps) {
  const [pending, setPending] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);

  async function revoke(id: string) {
    setPending(id);
    setError(null);
    try {
      await props.onRevoke(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke this phone');
    } finally {
      setPending(null);
    }
  }

  return (
    <Show when={props.phones.length > 0}>
      <div style={{ width: '100%', display: 'flex', 'flex-direction': 'column', gap: '6px' }}>
        <h3 style={{ margin: '0', 'font-size': '14px', color: theme.fg }}>Paired phones</h3>
        <ul
          style={{
            margin: '0',
            padding: '0',
            'list-style': 'none',
            display: 'flex',
            'flex-direction': 'column',
            gap: '6px',
          }}
        >
          <For each={props.phones}>
            {(phone) => (
              <li style={{ display: 'flex', 'align-items': 'center', gap: '8px' }}>
                <div style={{ flex: '1', 'min-width': '0', 'text-align': 'left' }}>
                  <div style={{ 'font-size': '13px', color: theme.fg }}>{phoneName(phone)}</div>
                  <div style={{ 'font-size': '12px', color: theme.fgSubtle }}>
                    {pairedLabel(phone)}
                    <Show when={phone.connected}> · Connected now</Show>
                  </div>
                </div>
                <button
                  onClick={() => void revoke(phone.id)}
                  disabled={pending() !== null}
                  aria-label={`Revoke access for ${phoneName(phone)}`}
                  style={{
                    padding: '4px 10px',
                    background: 'transparent',
                    border: `1px solid ${theme.border}`,
                    'border-radius': 'var(--radius-md)',
                    color: theme.fgMuted,
                    cursor: 'pointer',
                    'font-size': '12px',
                  }}
                >
                  Revoke
                </button>
              </li>
            )}
          </For>
        </ul>
        {/* Reserved so an error does not push the controls below it. */}
        <span
          role="status"
          style={{
            'min-height': '16px',
            'font-size': '12px',
            color: theme.error,
            visibility: error() ? 'visible' : 'hidden',
          }}
        >
          {error()}
        </span>
      </div>
    </Show>
  );
}
