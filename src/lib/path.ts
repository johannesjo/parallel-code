export function abbreviateHomePath(path: string): string {
  const prefixes = ['/home/', '/Users/'];
  for (const prefix of prefixes) {
    if (path.startsWith(prefix)) {
      const rest = path.slice(prefix.length);
      const slashIdx = rest.indexOf('/');
      if (slashIdx !== -1) return '~' + rest.slice(slashIdx);
      return '~';
    }
  }
  return path;
}

/** `/repo/docs/` + `spec.md` → `/repo/docs/spec.md` */
export function joinFolderPath(folder: string, file: string): string {
  return `${folder.replace(/[\\/]+$/, '')}/${file}`;
}

/** `/notes/design/` or `C:\notes\design` → `design`; the root names itself. */
export function folderName(folder: string): string {
  return (
    folder
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .pop() || folder
  );
}
