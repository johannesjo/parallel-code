/**
 * Files an OS runs, installs or launches when its default app opens them,
 * rather than showing them. Refused everywhere: nothing opens these as text.
 */
const EVERYWHERE = new Set([
  // Shell scripts and native executables.
  'sh',
  'bash',
  'exe',
  'bat',
  'cmd',
  'run',
  'appimage',
  'desktop',
  // macOS bundles, Terminal scripts and Terminal settings files, which can run a command.
  'app',
  'command',
  'tool',
  'terminal',
  // Installers.
  'pkg',
  'mpkg',
  'msi',
  'msp',
  'msix',
  'msixbundle',
  'appx',
  'appxbundle',
  'application',
  'appref-ms',
  'deb',
  'rpm',
  'snap',
  'flatpakref',
  // Visual Studio extensions, and Windows troubleshooting packs, which run their scripts.
  'vsix',
  'diagcab',
  // Windows programs, control-panel items and console snap-ins.
  'pif',
  'scr',
  'cpl',
  'msc',
  // Windows Script Host and HTML applications, which run with the user's rights.
  'jse',
  'vbs',
  'vbe',
  'wsf',
  'wsh',
  'hta',
  // Shortcuts, which can point at any program with any arguments.
  'lnk',
  'url',
  'scf',
  'settingcontent-ms',
  'fileloc',
  'webloc',
  'inetloc',
  // Registry imports; Java archives and Web Start files, which Java runs when it is installed.
  'reg',
  'jar',
  'jnlp',
  // Compiled help, which runs the scripts in it, and Excel add-ins, which Excel loads.
  'chm',
  'xll',
]);

/**
 * Elsewhere these are source files, or for `.com` configs named after a
 * domain, that open in an editor; refusing them there would only lose the click.
 * The rest are Windows files that launch something: an app install, a sandbox
 * with its logon command, a remote desktop session, or Explorer reaching out
 * to a share named in a theme, a library or a search location.
 */
const WINDOWS_ONLY = new Set([
  'js',
  'com',
  'ps1',
  'appinstaller',
  'wsb',
  'rdp',
  'theme',
  'themepack',
  'library-ms',
  'search-ms',
  'searchconnector-ms',
]);

/** The Python launchers of Windows and macOS run a script they open, compiled
 *  or not; Linux shows it. */
const PYTHON = new Set(['py', 'pyw', 'pyz', 'pyzw', 'pyc', 'pyo']);

/**
 * Files the OS default app would run rather than show, so nothing opens them
 * with it. `platform` is the OS that would open the file, as Node names it.
 */
export function isExecutablePath(filePath: string, platform: string): boolean {
  // A macOS bundle is a folder, so a link to `Foo.app/` would launch it too.
  // Windows drops trailing dots and spaces, so `setup.js.` opens `setup.js`.
  const name = filePath.replace(/[\\/. ]+$/, '');
  const ext = /\.([^./\\]+)$/.exec(name)?.[1]?.toLowerCase();
  if (!ext) return false;
  if (EVERYWHERE.has(ext)) return true;
  if (platform === 'win32' && WINDOWS_ONLY.has(ext)) return true;
  return (platform === 'win32' || platform === 'darwin') && PYTHON.has(ext);
}
