import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { documentCodeFolder } from './code-folder.js';

const made: string[] = [];

function folder(files: Record<string, string>): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'pc-codefolder-')));
  made.push(dir);
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

function repo(files: Record<string, string>): string {
  const dir = folder(files);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (made.length) fs.rmSync(made.pop() as string, { recursive: true, force: true });
});

const SPEC = '# Spec\n';
const CODE = 'export const retries = 3;\n';

describe('documentCodeFolder', () => {
  it('reads the code of a quick edit where the original lies, not in its private copy', async () => {
    const original = repo({ 'docs/spec.md': SPEC, 'src/limits.ts': CODE });
    const copy = repo({ 'spec.md': SPEC });

    const found = await documentCodeFolder(copy, path.join(original, 'docs', 'spec.md'));

    expect(found).toBe(original);
  });

  it('finds none for a quick edit of a loose file, whatever lies beside it', async () => {
    const loose = folder({ 'notes.md': SPEC, 'backup.ts': CODE });
    const copy = repo({ 'notes.md': SPEC });

    expect(await documentCodeFolder(copy, path.join(loose, 'notes.md'))).toBeNull();
  });

  it('finds none where the repository is the home folder or holds it', async () => {
    const home = repo({ 'notes/spec.md': SPEC, 'bin/tool.ts': CODE, 'me/.profile': '' });
    const source = path.join(home, 'notes', 'spec.md');
    const copy = repo({ 'spec.md': SPEC });

    vi.spyOn(os, 'homedir').mockReturnValue(home);
    expect(await documentCodeFolder(copy, source)).toBeNull();
    expect(await documentCodeFolder(home)).toBeNull();

    vi.spyOn(os, 'homedir').mockReturnValue(path.join(home, 'me'));
    expect(await documentCodeFolder(copy, source)).toBeNull();

    // A repository inside the home folder is the usual case, and is read.
    vi.spyOn(os, 'homedir').mockReturnValue(path.dirname(home));
    expect(await documentCodeFolder(copy, source)).toBe(home);
  });

  it('finds none for a quick edit in a repository of writing', async () => {
    const original = repo({ 'chapters/one.md': SPEC, 'outline.md': SPEC });
    const copy = repo({ 'one.md': SPEC });

    expect(await documentCodeFolder(copy, path.join(original, 'chapters', 'one.md'))).toBeNull();
  });

  it('finds none once the original and its folder are gone', async () => {
    const copy = repo({ 'spec.md': SPEC });

    expect(await documentCodeFolder(copy, path.join(copy, 'gone', 'spec.md'))).toBeNull();
  });

  it('takes a document project as it is: its own folder, when code lies in it', async () => {
    const writing = repo({ 'notes.md': SPEC });
    const mixed = repo({ 'README.md': SPEC, 'src/limits.ts': CODE });

    expect(await documentCodeFolder(writing)).toBeNull();
    expect(await documentCodeFolder(mixed)).toBe(mixed);
  });
});
