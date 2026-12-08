const EXECUTABLE_RE = /\.(sh|bash|exe|bat|cmd|app|command|desktop|appimage|run)$/i;

/** Files the OS default app would run rather than show, so nothing opens them with it. */
export function isExecutablePath(filePath: string): boolean {
  // A macOS bundle is a folder, so a link to `Foo.app/` would launch it too.
  return EXECUTABLE_RE.test(filePath.replace(/\/+$/, ''));
}

/**
 * Types Windows runs when opened: Script Host, mshta, msiexec, control panel,
 * and Python, whose installer makes running its scripts the default.
 */
const WINDOWS_RUNS_RE =
  /\.(com|scr|pif|cpl|msi|msp|hta|js|jse|vbs|vbe|wsf|wsh|lnk|reg|jar|py|pyw)$/i;

/**
 * Files the default app on `platform` would run rather than show. Wider than
 * `isExecutablePath` on Windows, where opening a `.js` file runs it.
 */
export function runsWhenOpened(filePath: string, platform: string): boolean {
  return isExecutablePath(filePath) || (platform === 'win32' && WINDOWS_RUNS_RE.test(filePath));
}
