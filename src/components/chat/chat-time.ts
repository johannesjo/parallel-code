/** "14:32" today, "Dec 9, 14:32" earlier this year, and with the year before that,
 *  in the reader's own clock format. */
export function messageTime(at: number, now = Date.now(), locale?: string): string {
  const date = new Date(at);
  const today = new Date(now);
  const options: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };
  if (date.toDateString() !== today.toDateString()) {
    options.month = 'short';
    options.day = 'numeric';
  }
  if (date.getFullYear() !== today.getFullYear()) options.year = 'numeric';
  return date.toLocaleString(locale, options);
}

/** "45s", "3m 05s", or "1h 12m" once a turn runs past the hour. */
export function turnLength(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`;
}
