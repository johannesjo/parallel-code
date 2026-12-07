import { For, Show, createMemo, createSignal } from 'solid-js';
import type { JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { store, refreshUsage, USAGE_PROVIDERS } from '../store/store';
import { theme } from '../lib/theme';
import { sf } from '../lib/fontScale';
import type { CreditUsage, UsageProvider, UsageWindow } from '../ipc/types';
import type { UsageState } from '../store/types';
import { ResourcesPanel } from './ResourcesPanel';
import {
  USAGE_WARN_PERCENT,
  formatCurrency,
  formatFetchedAt,
  formatReset,
  hasUsageSnapshot,
  remainingPercent,
  usageVisible,
} from './usage-format';

const PROVIDER_LABELS: Record<UsageProvider, string> = {
  claude: 'Claude',
  codex: 'Codex',
  antigravity: 'Antigravity',
};
/** Keeps an error-only card readable; with meters, the card grows to fit them. */
const POPOVER_MIN_WIDTH = 300;
const POPOVER_BAR_WIDTH = 120;
/** Closest the popover gets to the window's edges. */
const VIEWPORT_MARGIN = 8;

/**
 * A meter's cells are label, bar, amount and detail. In the status bar they
 * run inline. In the popover each meter is a row of one shared grid, so bars
 * and text line up from row to row whatever the width of each row's text.
 */
type MeterLayout = 'inline' | 'row';
const METER_LAYOUT: Record<MeterLayout, JSX.CSSProperties> = {
  inline: { display: 'inline-flex', 'align-items': 'center', gap: '6px' },
  row: {
    display: 'grid',
    'grid-template-columns': 'subgrid',
    'grid-column': '1 / -1',
    'align-items': 'center',
  },
};

function UsageMeter(props: {
  label: string;
  window: UsageWindow;
  width?: number;
  layout?: MeterLayout;
}) {
  const warn = () => props.window.usedPercent >= USAGE_WARN_PERCENT;
  const color = () => (warn() ? theme.warning : theme.accent);
  // The bar drains: filled means budget still available, matching the "% left" readout.
  const left = () => remainingPercent(props.window);
  const reset = () => (left() === 100 ? '' : formatReset(props.window.resetsAt));

  return (
    <span style={METER_LAYOUT[props.layout ?? 'inline']}>
      <span style={{ color: theme.fgSubtle }}>{props.label}</span>
      <span
        role="progressbar"
        aria-label={`${props.label} window remaining`}
        aria-valuenow={left()}
        aria-valuemin={0}
        aria-valuemax={100}
        style={{
          width: `${props.width ?? 56}px`,
          height: '5px',
          'border-radius': 'var(--radius-xs)',
          background: theme.bgInput,
          border: `1px solid ${theme.border}`,
          overflow: 'hidden',
        }}
      >
        <span
          style={{
            display: 'block',
            height: '100%',
            width: `${left()}%`,
            background: color(),
          }}
        />
      </span>
      <span style={{ color: warn() ? theme.warning : theme.fg, 'font-weight': '500' }}>
        {left()}% left
      </span>
      <Show when={reset()}>
        <span style={{ color: theme.fgSubtle }}>{reset()}</span>
      </Show>
    </span>
  );
}

function CreditMeter(props: { credit: CreditUsage; width?: number; layout?: MeterLayout }) {
  const usedText = () => formatCurrency(props.credit.used, props.credit.currency);
  const limitText = () =>
    props.credit.limit !== null ? formatCurrency(props.credit.limit, props.credit.currency) : null;
  const percent = () => (props.credit.limit !== null ? props.credit.usedPercent : null);
  // Not a truthy check: 0% used with a limit set still draws an empty meter.
  const hasPercent = () => percent() !== null;
  const pct = () => percent() ?? 0;
  const warn = () => (props.credit.usedPercent ?? 0) >= USAGE_WARN_PERCENT;
  const color = () => (warn() ? theme.warning : theme.accent);

  return (
    <span style={METER_LAYOUT[props.layout ?? 'inline']}>
      <span style={{ color: theme.fgSubtle }}>Credits</span>
      <Show when={hasPercent()}>
        <span
          role="progressbar"
          aria-label="Credit usage"
          aria-valuenow={Math.round(pct())}
          aria-valuemin={0}
          aria-valuemax={100}
          style={{
            width: `${props.width ?? 80}px`,
            height: '5px',
            'border-radius': 'var(--radius-xs)',
            background: theme.bgInput,
            border: `1px solid ${theme.border}`,
            overflow: 'hidden',
          }}
        >
          <span
            style={{
              display: 'block',
              height: '100%',
              width: `${Math.min(100, Math.max(0, pct()))}%`,
              background: color(),
            }}
          />
        </span>
      </Show>
      {/* Pinned to the amount column: without a limit there is no bar before it. */}
      <span
        style={{
          color: warn() ? theme.warning : theme.fg,
          'font-weight': '500',
          'grid-column': '3',
        }}
      >
        {limitText() ? `${usedText()} / ${limitText()}` : `${usedText()} used`}
      </span>
      <Show when={hasPercent()}>
        <span style={{ color: theme.fgSubtle }}>({Math.round(pct())}%)</span>
      </Show>
    </span>
  );
}

/** Glance-only detail card above a provider's bar entry: both windows, last refresh, any error. */
function UsagePopover(props: {
  provider: UsageProvider;
  usage: UsageState;
  anchor: { left: number; bottom: number };
}) {
  const footer = () => {
    if (props.usage.refreshing) return 'Refreshing usage…';
    if (props.usage.status === 'error')
      return `Refresh failed: ${props.usage.error} · click to retry`;
    const at = props.usage.fetchedAt;
    return `${at ? `Updated ${formatFetchedAt(at)} · ` : ''}click to refresh`;
  };

  return (
    <Portal>
      {/* A strip across the window. The spacer sets the card under the hovered
          entry and gives way first, so a card that would run past the right
          edge slides left instead, however wide its content makes it. */}
      <div
        data-testid="usage-popover"
        style={{
          position: 'fixed',
          left: `${VIEWPORT_MARGIN}px`,
          right: `${VIEWPORT_MARGIN}px`,
          bottom: `${props.anchor.bottom}px`,
          display: 'flex',
          'pointer-events': 'none',
          'z-index': 'var(--z-modal)',
        }}
      >
        <span style={{ flex: `0 1 ${Math.max(0, props.anchor.left - VIEWPORT_MARGIN)}px` }} />
        <div
          style={{
            flex: 'none',
            'min-width': `${POPOVER_MIN_WIDTH}px`,
            'max-width': '100%',
            background: theme.bgElevated,
            border: `1px solid ${theme.border}`,
            'border-radius': 'var(--radius-sm)',
            'box-shadow': '0 4px 16px rgba(0, 0, 0, 0.3)',
            padding: '8px 10px',
            'font-family': "'JetBrains Mono', monospace",
            'font-size': sf(11),
            color: theme.fgMuted,
            display: 'flex',
            'flex-direction': 'column',
            gap: '6px',
          }}
        >
          <div
            style={{
              color: theme.fgSubtle,
              'font-weight': '600',
              'text-transform': 'uppercase',
              'letter-spacing': '0.05em',
              'font-size': sf(11),
            }}
          >
            {PROVIDER_LABELS[props.provider]} usage
          </div>
          <Show when={hasUsageSnapshot(props.usage)}>
            <div
              style={{
                display: 'grid',
                'grid-template-columns': 'repeat(4, auto)',
                'justify-content': 'start',
                gap: '6px',
                'white-space': 'nowrap',
              }}
            >
              <Show when={props.usage.fiveHour}>
                {(w) => (
                  <UsageMeter label="5h" window={w()} width={POPOVER_BAR_WIDTH} layout="row" />
                )}
              </Show>
              <Show when={props.usage.sevenDay}>
                {(w) => (
                  <UsageMeter label="7d" window={w()} width={POPOVER_BAR_WIDTH} layout="row" />
                )}
              </Show>
              <Show when={props.usage.creditUsage}>
                {(c) => <CreditMeter credit={c()} width={POPOVER_BAR_WIDTH} layout="row" />}
              </Show>
            </div>
          </Show>
          {/* Wraps at the card's width instead of setting it: a refresh error can be long. */}
          <div
            style={{
              contain: 'inline-size',
              color: props.usage.status === 'error' ? theme.warning : theme.fgSubtle,
              'font-size': sf(11),
            }}
          >
            {footer()}
          </div>
        </div>
      </div>
    </Portal>
  );
}

/** Where the popover opens: above the hovered entry, from its left edge. */
function popoverAnchor(rect: DOMRect): { left: number; bottom: number } {
  return { left: rect.left, bottom: window.innerHeight - rect.top + 6 };
}

/**
 * One provider's bar entry: just the five-hour window, which is the one that
 * bites mid-session. Hovering shows the rest; clicking refreshes this provider.
 */
function ProviderUsage(props: { provider: UsageProvider }) {
  const usage = () => store.usage[props.provider];
  const stale = () => usage().status === 'error' && hasUsageSnapshot(usage());
  const [anchor, setAnchor] = createSignal<{ left: number; bottom: number } | null>(null);
  // Fall back to the weekly window so a provider without a five-hour one still shows something.
  const headline = createMemo(() => {
    const u = usage();
    if (u.fiveHour) return { label: '5h', window: u.fiveHour };
    if (u.sevenDay) return { label: '7d', window: u.sevenDay };
    return null;
  });

  return (
    <Show when={usageVisible(usage())}>
      <span
        role="status"
        aria-busy={usage().refreshing ? true : undefined}
        onClick={() => void refreshUsage(props.provider, { force: true })}
        onMouseEnter={(e) => setAnchor(popoverAnchor(e.currentTarget.getBoundingClientRect()))}
        onMouseLeave={() => setAnchor(null)}
        style={{
          display: 'inline-flex',
          'align-items': 'center',
          gap: '10px',
          cursor: usage().refreshing ? 'wait' : 'pointer',
          opacity: stale() ? '0.6' : '1',
        }}
      >
        <span
          style={{
            color: theme.fgSubtle,
            'text-transform': 'uppercase',
            'letter-spacing': '0.05em',
            display: 'inline-flex',
            'align-items': 'center',
            gap: '6px',
          }}
        >
          {PROVIDER_LABELS[props.provider]}
          <Show when={usage().refreshing}>
            <span
              class="inline-spinner"
              aria-hidden="true"
              style={{ width: '9px', height: '9px', 'border-width': '1.5px' }}
            />
          </Show>
        </span>
        <Show when={headline()}>{(h) => <UsageMeter label={h().label} window={h().window} />}</Show>
        {/* Pay-per-use logins have no rate-limit windows; their spend is the headline. */}
        <Show when={!headline() && usage().creditUsage}>{(c) => <CreditMeter credit={c()} />}</Show>
        <Show when={!hasUsageSnapshot(usage())}>
          <span>usage unavailable · {usage().error}</span>
        </Show>
      </span>
      <Show when={anchor()}>
        {(a) => <UsagePopover provider={props.provider} usage={usage()} anchor={a()} />}
      </Show>
    </Show>
  );
}

/**
 * Bottom bar with the rate-limit windows of every agent subscription the app
 * can read (Claude Code, Codex, Antigravity) and the resources panel on the right. A
 * provider's entry stays hidden until its first successful read, and
 * permanently when it has no subscription login (API-key users).
 */
export function UsageStatusBar() {
  return (
    <div
      style={{
        height: '24px',
        'min-height': '24px',
        display: 'flex',
        'align-items': 'center',
        gap: '28px',
        padding: '0 10px',
        'border-top': `1px solid ${theme.border}`,
        'font-family': "'JetBrains Mono', monospace",
        'font-size': sf(11),
        color: theme.fgMuted,
        'white-space': 'nowrap',
        overflow: 'hidden',
        'user-select': 'none',
        'flex-shrink': '0',
      }}
    >
      <For each={USAGE_PROVIDERS}>{(provider) => <ProviderUsage provider={provider} />}</For>
      <ResourcesPanel />
    </div>
  );
}
