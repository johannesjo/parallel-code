/** `a, b, c and 2 more`: short enough for a message. */
export function fileList(files: string[], max = 5): string {
  const shown = files.slice(0, max).join(', ');
  return files.length > max ? `${shown} and ${files.length - max} more` : shown;
}
