import fs from 'fs';
import os from 'os';
import path from 'path';

import { afterEach, describe, expect, it } from 'vitest';

import { verifyTourCitations } from './tour-citations.js';

const tempDirs: string[] = [];

function makeDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-citations-'));
  tempDirs.push(dir);
  return dir;
}

function write(root: string, relative: string, content: string): void {
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const LIMITS = [
  'export const LIMITS = {',
  '  retries: 3,',
  '  timeoutMs: 5000,',
  '};',
  '',
  'export function retry() {',
  '  return LIMITS.retries;',
  '}',
].join('\n');

describe('verifyTourCitations', () => {
  it('keeps a citation whose quoted code is on the named line', async () => {
    const root = makeDir();
    write(root, 'src/limits.ts', LIMITS);
    expect(
      await verifyTourCitations(root, [
        { filePath: 'src/limits.ts', line: 2, code: 'retries: 3,' },
      ]),
    ).toEqual([2]);
  });

  it('ignores how the line is indented and spaced', async () => {
    const root = makeDir();
    write(root, 'src/limits.ts', LIMITS);
    expect(
      await verifyTourCitations(root, [
        { filePath: 'src/limits.ts', line: 3, code: '      timeoutMs:   5000,' },
      ]),
    ).toEqual([3]);
  });

  it('corrects a line number that is off to the nearest line holding the code', async () => {
    const root = makeDir();
    write(root, 'src/limits.ts', `${LIMITS}\n\n// later\n  return LIMITS.retries;\n`);
    // Named 5; the code is on 7 and again on 11.
    expect(
      await verifyTourCitations(root, [
        { filePath: 'src/limits.ts', line: 5, code: 'return LIMITS.retries;' },
      ]),
    ).toEqual([7]);
  });

  it('drops a citation whose code is nowhere in the file', async () => {
    const root = makeDir();
    write(root, 'src/limits.ts', LIMITS);
    expect(
      await verifyTourCitations(root, [
        { filePath: 'src/limits.ts', line: 2, code: 'retries: 5,' },
      ]),
    ).toEqual([null]);
  });

  it('drops a citation of a file that is not there, and keeps checking the others', async () => {
    const root = makeDir();
    write(root, 'src/limits.ts', LIMITS);
    expect(
      await verifyTourCitations(root, [
        { filePath: 'src/gone.ts', line: 1, code: 'retries: 3,' },
        { filePath: 'src/limits.ts', line: 2, code: 'retries: 3,' },
      ]),
    ).toEqual([null, 2]);
  });

  // A misquoted value would otherwise pass as checked: the file says 100_000, not 10.
  it('drops a quote that is only part of a word or number the line has', async () => {
    const root = makeDir();
    write(root, 'src/limits.ts', 'export const TIMEOUT_MS = 100_000;\nconst maxRetries = 30;\n');
    expect(
      await verifyTourCitations(root, [
        { filePath: 'src/limits.ts', line: 1, code: 'export const TIMEOUT_MS = 10' },
        { filePath: 'src/limits.ts', line: 2, code: 'Retries = 30;' },
        { filePath: 'src/limits.ts', line: 2, code: 'maxRetries = 30' },
      ]),
    ).toEqual([null, null, 2]);
  });

  it('drops code too short to tell one line from another', async () => {
    const root = makeDir();
    write(root, 'src/limits.ts', LIMITS);
    expect(
      await verifyTourCitations(root, [{ filePath: 'src/limits.ts', line: 4, code: '};' }]),
    ).toEqual([null]);
  });

  it('never reads outside the worktree', async () => {
    const outside = makeDir();
    write(outside, 'secret.ts', 'const apiToken = readToken();');
    const root = makeDir();
    fs.symlinkSync(path.join(outside, 'secret.ts'), path.join(root, 'link.ts'));
    const code = 'const apiToken = readToken();';
    expect(
      await verifyTourCitations(root, [
        { filePath: `../${path.basename(outside)}/secret.ts`, line: 1, code },
        { filePath: path.join(outside, 'secret.ts'), line: 1, code },
        { filePath: 'link.ts', line: 1, code },
      ]),
    ).toEqual([null, null, null]);
  });

  it('drops a malformed citation instead of failing the rest', async () => {
    const root = makeDir();
    write(root, 'src/limits.ts', LIMITS);
    expect(
      await verifyTourCitations(root, [
        { filePath: 'src/limits.ts', line: 0, code: 'retries: 3,' },
        { filePath: 'src/limits.ts', code: 'retries: 3,' },
        'src/limits.ts:2',
        { filePath: 'src/limits.ts', line: 2, code: 'retries: 3,' },
      ]),
    ).toEqual([null, null, null, 2]);
  });

  it('refuses anything but a bounded list', async () => {
    const root = makeDir();
    await expect(verifyTourCitations(root, 'src/limits.ts')).rejects.toThrow(/list/);
    await expect(
      verifyTourCitations(
        root,
        Array.from({ length: 500 }, () => ({ filePath: 'a.ts', line: 1, code: 'retries: 3,' })),
      ),
    ).rejects.toThrow(/Too many/);
  });
});
