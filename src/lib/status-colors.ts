import { theme } from './theme';

/** Map a git status letter (M, A, D, ?) to a theme color. */
export function getStatusColor(status: string): string {
  return (
    { M: theme.warning, A: theme.success, D: theme.error, '?': theme.fgMuted }[status] ??
    theme.fgMuted
  );
}

/** A theme colour for small text in a diff: some text colour in it, to be readable on tinted lines. */
export function diffTextColor(color: string): string {
  return `color-mix(in srgb, ${color} 70%, ${theme.fg})`;
}
