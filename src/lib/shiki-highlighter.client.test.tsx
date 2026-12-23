import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Highlighter } from 'shiki';

// Captures the highlighter the module creates, to see which grammars it loaded.
const created: Highlighter[] = [];
vi.mock('shiki', async (importOriginal) => {
  const actual = await importOriginal<typeof import('shiki')>();
  return {
    ...actual,
    createHighlighter: async (...args: Parameters<typeof actual.createHighlighter>) => {
      const hl = await actual.createHighlighter(...args);
      created.push(hl);
      return hl;
    },
  };
});

type Module = typeof import('./shiki-highlighter');
let highlightLines: Module['highlightLines'];
let detectLang: Module['detectLang'];
let isHighlighterWarm: Module['isHighlighterWarm'];

// A fresh module per test, so no test sees grammars an earlier one loaded.
beforeEach(async () => {
  vi.resetModules();
  created.length = 0;
  ({ detectLang, highlightLines, isHighlighterWarm } = await import('./shiki-highlighter'));
});

describe('highlightLines', () => {
  it('reports the highlighter warm only after it has highlighted code', async () => {
    expect(isHighlighterWarm()).toBe(false);
    await highlightLines('{"a": 1}', 'json');
    expect(isHighlighterWarm()).toBe(true);
  });

  it('loads only the grammar a block needs, not every supported language', async () => {
    await highlightLines('{"a": 1}', 'json');
    const loaded = created[0]?.getLoadedLanguages() ?? [];
    expect(loaded).toContain('json');
    expect(loaded).not.toContain('python');
    expect(loaded).not.toContain('rust');
  });

  it('highlights a fence written with an alias such as ts', async () => {
    const [line] = await highlightLines('const answer = 42;', 'ts');
    expect(line).toMatch(/<span style="color:var\(--code-\w+, #\w{6}\)">const<\/span>/);
  });

  it('leaves a language outside the supported set as plain escaped text', async () => {
    const lines = await highlightLines('DISPLAY "a < b".', 'cobol');
    expect(lines).toEqual(['DISPLAY &quot;a &lt; b&quot;.']);
  });

  it('highlights Dockerfiles and Makefiles, whose grammars go by other names', async () => {
    const [docker] = await highlightLines('FROM node:22', detectLang('app/Dockerfile'));
    const [make] = await highlightLines('build:\n\tnpm run build', detectLang('Makefile'));
    const [fence] = await highlightLines('FROM node:22', 'dockerfile');
    expect(docker).toContain('<span style="color:');
    expect(make).toContain('<span style="color:');
    expect(fence).toContain('<span style="color:');
  });

  it('keeps colouring the languages other grammars used to bring along', async () => {
    const [graphql] = await highlightLines('query { user { id } }', 'graphql');
    const [regex] = await highlightLines('^a+$', 'regex');
    expect(graphql).toMatch(/<span style="color:var\(--code-\w+, #\w{6}\)">query<\/span>/);
    expect(regex).toMatch(/<span style="color:var\(--code-\w+, #\w{6}\)">\^<\/span>/);
  });

  it('highlights code inside fences of a Markdown file', async () => {
    const lines = await highlightLines('# Setup\n\n```python\nimport os\n```', 'markdown');
    expect(lines[3]).toMatch(/<span style="color:var\(--code-\w+, #\w{6}\)">import<\/span>/);
  });

  it('tries a grammar again after a failed load', async () => {
    await highlightLines('', 'plaintext');
    const hl = created[0];
    if (!hl) throw new Error('highlighter not created yet');
    const load = vi.spyOn(hl, 'loadLanguage').mockRejectedValueOnce(new Error('chunk failed'));
    await expect(highlightLines('x = 1', 'python')).rejects.toThrow('chunk failed');
    load.mockRestore();
    const [line] = await highlightLines('x = 1', 'python');
    expect(line).toContain('<span style="color:');
  });

  it('highlights blocks of one new language requested at the same time', async () => {
    const [a, b] = await Promise.all([
      highlightLines('fn main() {}', 'rust'),
      highlightLines('let x = 1;', 'rs'),
    ]);
    expect(a?.[0]).toContain('<span style="color:');
    expect(b?.[0]).toContain('<span style="color:');
  });
});
