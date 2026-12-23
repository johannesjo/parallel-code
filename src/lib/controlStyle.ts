import { theme } from './theme';

/**
 * Shared color treatment for compact toggle/pill controls: accent-tinted when
 * active, muted-on-transparent otherwise. The label stays in the text color, as
 * accent-on-accent is too faint in several looks. Returns only the
 * active-dependent color props so each caller keeps its own sizing and typography.
 * A look that marks these controls differently sets the --control-* tokens.
 */
export function accentControlColors(active: boolean) {
  return {
    background: active
      ? `var(--control-on-bg, color-mix(in srgb, ${theme.accent} 15%, transparent))`
      : 'transparent',
    border: `1px solid ${active ? `var(--control-on-border, ${theme.accent})` : theme.border}`,
    color: active ? `var(--control-on-fg, ${theme.fg})` : theme.fgMuted,
  } as const;
}
