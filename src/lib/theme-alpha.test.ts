import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { theme } from './theme';

const SRC = resolve(__dirname, '..');

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(file);
    return /\.tsx?$/.test(entry.name) ? [file] : [];
  });

describe('theme colour tints', () => {
  it('keeps every theme token a CSS variable', () => {
    for (const value of Object.values(theme)) expect(value).toMatch(/^var\(--[\w-]+\)$/);
  });

  // A hex alpha after a token renders as e.g. `var(--accent)22`, which the
  // browser drops without an error, so the tint silently disappears; use
  // color-mix(in srgb, <token> N%, transparent) instead.
  it('never appends a hex alpha to a theme token', () => {
    const offenders = sourceFiles(SRC).flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, i) =>
          /\$\{theme\.\w+\}[0-9a-fA-F]{2}/.test(line) ? [`${relative(SRC, file)}:${i + 1}`] : [],
        ),
    );
    expect(offenders).toEqual([]);
  });
});
