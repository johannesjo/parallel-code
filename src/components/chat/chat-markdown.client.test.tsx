import { createRoot, createSignal } from 'solid-js';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  FILE_LINK_PREFIX,
  createChatMarkdown,
  linkedFile,
  renderChatMarkdown,
} from './chat-markdown';
import type { ChatFiles } from '../../lib/chat-file-lookup';
import { highlightLines } from '../../lib/shiki-highlighter';

const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);

// The first highlight loads shiki and its grammars, which on a busy machine takes
// longer than `vi.waitFor` waits; loaded here, it counts against no test's wait.
beforeAll(async () => {
  await Promise.all(['js', 'ts'].map((lang) => highlightLines('const a = 1;', lang)));
});

// happy-dom's DOM does not let DOMPurify strip attributes as a browser does, so the
// shared sanitize policy is not asserted here; the link rules below do not rely on it.
describe('chat markdown', () => {
  it('routes cited worktree files to the editor, including file:line locations', () => {
    const html = renderChatMarkdown('See [app](src/app.ts) and [readme](README.md:12).');
    expect(hrefs(html)).toEqual([
      `${FILE_LINK_PREFIX}${encodeURIComponent('src/app.ts')}`,
      `${FILE_LINK_PREFIX}${encodeURIComponent('README.md:12')}`,
    ]);
  });

  it('recognizes absolute Windows citations with either separator', () => {
    for (const path of ['C:/repo/src/App.ts#L12', 'C:\\repo\\src\\App.ts:12']) {
      expect(hrefs(renderChatMarkdown(`[Source](${path})`))).toEqual([
        `${FILE_LINK_PREFIX}${encodeURIComponent(path)}`,
      ]);
    }
  });

  it('leaves web, mail and in-page links as written', () => {
    const html = renderChatMarkdown(
      '[docs](https://example.com/a) [mail](mailto:a@example.com) [top](#top)',
    );
    expect(hrefs(html)).toEqual(['https://example.com/a', 'mailto:a@example.com', '#top']);
  });

  it('shows the file destination on hover and keeps an explicit link title', () => {
    const root = document.createElement('div');
    root.innerHTML = renderChatMarkdown(
      '[Total](src/checkout.ts#L2) and [Receipt](src/receipt.ts "Receipt calculation")',
    );
    expect([...root.querySelectorAll('a')].map((link) => link.title)).toEqual([
      'src/checkout.ts#L2',
      'Receipt calculation',
    ]);
  });

  it('shows a script link as its text, never as a link', () => {
    const html = renderChatMarkdown('[click me](javascript:alert(1))');
    expect(html).not.toContain('<a');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('click me');
  });

  it('shows a web image as a link, so nothing loads without a click', () => {
    const html = renderChatMarkdown(
      '![chart](https://attacker.example/p.png?d=secret) ![](https://example.com/q.png)',
    );
    expect(html).not.toContain('<img');
    expect(hrefs(html)).toEqual([
      'https://attacker.example/p.png?d=secret',
      'https://example.com/q.png',
    ]);
    expect(html).toContain('>chart</a>');
    expect(html).toContain('>https://example.com/q.png</a>');
  });

  it('shows an image with another scheme as its alt text', () => {
    const html = renderChatMarkdown('![a](javascript:alert(1)) ![b](file:///etc/passwd)');
    expect(html).not.toMatch(/<(img|a)\b/);
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('file:');
    expect(html).toContain('a b');
  });

  it.each(['https://example.com/chart.png', 'file:///tmp/chart.png'])(
    'preserves image description entities while escaping markup for %s',
    (href) => {
      const container = document.createElement('div');
      container.innerHTML = renderChatMarkdown(
        `![A &amp; B & C &#60; D &#x1F642; <span>label</span>](${href})`,
      );
      expect(container.textContent?.trim()).toBe('A & B & C < D 🙂 <span>label</span>');
      expect(container.querySelector('img, span')).toBeNull();
    },
  );

  it('links a local image, which has no web address to load from', () => {
    for (const path of ['/tmp/shot.png', 'docs/shot.png'])
      expect(renderChatMarkdown(`![The board](${path})`)).toContain(
        `<a href="${FILE_LINK_PREFIX}${encodeURIComponent(path)}" title="${path}">The board</a>`,
      );
    expect(renderChatMarkdown('![](file:///tmp/shot.png)')).toContain('>/tmp/shot.png</a>');
    // A network path stays text: reading it would send credentials to that host.
    expect(renderChatMarkdown('![x](//host/share/a.png)')).not.toContain('<a ');
  });

  it.each([
    ['[![Build](https://ci.example/b.svg)](https://ci.example/run)', 'https://ci.example/run'],
    ['[**![Build](docs/b.png)**](https://ci.example/run)', 'https://ci.example/run'],
    [
      '[![Build](/tmp/b.png)](src/app.ts)',
      `${FILE_LINK_PREFIX}${encodeURIComponent('src/app.ts')}`,
    ],
  ])('keeps the link around an image, with the image as its text: %s', async (markdown, href) => {
    // A code block brings in the highlighting renderer, which parses on its own.
    const highlighted = createRoot(() =>
      createChatMarkdown(
        () => `${markdown}\n\n\`\`\`js\nx\n\`\`\``,
        () => false,
      ),
    );
    await vi.waitFor(() => expect(highlighted()).toContain('shiki-block'));
    for (const html of [renderChatMarkdown(markdown), highlighted()]) {
      expect(hrefs(html)).toEqual([href]);
      expect(html).toMatch(/>(<strong>)?Build(<\/strong>)?<\/a>/);
    }
  });

  it('names an undescribed image inside a link by its address, so the link stays visible', () => {
    const html = renderChatMarkdown('[![](docs/b.png)](https://ci.example/run)');
    expect(hrefs(html)).toEqual(['https://ci.example/run']);
    expect(html).toContain('>docs/b.png</a>');
  });

  it('still shows an inline data image', () => {
    const html = renderChatMarkdown('![dot](data:image/png;base64,iVBORw0KGgo=)');
    expect(html).toContain('<img src="data:image/png;base64,iVBORw0KGgo=" alt="dot"');
  });

  it('keeps web images as links once code blocks are highlighted', async () => {
    const source = '![A &amp; B](https://attacker.example/p.png)\n\n```ts\nconst a = 1;\n```';
    const html = createRoot(() =>
      createChatMarkdown(
        () => source,
        () => false,
      ),
    );
    await vi.waitFor(() => expect(html()).toContain('shiki-block'));
    expect(html()).not.toContain('<img');
    expect(hrefs(html())).toEqual(['https://attacker.example/p.png']);
    const container = document.createElement('div');
    container.innerHTML = html();
    expect(container.querySelector('a')?.textContent).toBe('A & B');
  });

  it('links absolute and home paths written as plain text or inline code', () => {
    const html = renderChatMarkdown(
      'Open /home/me/tmp/work-recap/2026-12-10/work-recap.html, then `~/notes/` and (/etc/hosts:3).',
    );
    expect(hrefs(html)).toEqual([
      `${FILE_LINK_PREFIX}${encodeURIComponent('/home/me/tmp/work-recap/2026-12-10/work-recap.html')}`,
      `${FILE_LINK_PREFIX}${encodeURIComponent('~/notes/')}`,
      `${FILE_LINK_PREFIX}${encodeURIComponent('/etc/hosts:3')}`,
    ]);
    const root = document.createElement('div');
    root.innerHTML = html;
    expect([...root.querySelectorAll('a')].map((link) => link.innerHTML)).toEqual([
      '/home/me/tmp/work-recap/2026-12-10/work-recap.html',
      '<code>~/notes/</code>',
      '/etc/hosts:3',
    ]);
  });

  it('links file:// addresses in text, inline code and links to the local file', () => {
    const html = renderChatMarkdown(
      'Open file:///home/me/mockups/a%20b.html. Then `file:///tmp/100%25%23.html` and [the doc](file:///C:/repo/README.md?x=1).',
    );
    expect(hrefs(html).map(linkedFile)).toEqual([
      '/home/me/mockups/a b.html',
      '/tmp/100%#.html',
      'C:/repo/README.md',
    ]);
    const root = document.createElement('div');
    root.innerHTML = html;
    expect([...root.querySelectorAll('a')].map((link) => link.innerHTML)).toEqual([
      'file:///home/me/mockups/a%20b.html',
      '<code>file:///tmp/100%25%23.html</code>',
      'the doc',
    ]);
  });

  it('leaves remote and malformed file addresses as text', () => {
    const html = renderChatMarkdown(
      'file://host/share/a.txt file:///tmp/bad%zz.txt [x](file://host/a.txt) notafile:///tmp/a.txt ' +
        '[y](file:////server/share/x.html) file:///%2F%2Fserver/x.html [z](file:///tmp/%00x.html)',
    );
    expect(html).not.toContain('<a');
  });

  it('leaves slashes inside words, URLs, lone roots and existing links alone', () => {
    const html = renderChatMarkdown(
      'and/or 1/2 a /b /usr //host/share https://example.com/a/b.html `npm run /x y` [see /tmp/a.txt](https://example.com) [`/tmp/b.txt`](https://example.com)',
    );
    expect(hrefs(html)).toEqual([
      'https://example.com/a/b.html',
      'https://example.com',
      'https://example.com',
    ]);
  });

  it('links no shorter path than the agent wrote, and no lone root before an ellipsis', () => {
    const html = renderChatMarkdown(
      'See /home/josé/x.md or /tmp/file(1).txt or /tmp/a%20b.txt or /usr/... later',
    );
    expect(hrefs(html)).toEqual([]);
  });

  it('keeps bare paths linked once code blocks are highlighted', async () => {
    const source = 'Wrote /tmp/out/report.html\n\n```ts\nconst a = 1;\n```';
    const html = createRoot(() =>
      createChatMarkdown(
        () => source,
        () => false,
      ),
    );
    await vi.waitFor(() => expect(html()).toContain('shiki-block'));
    expect(hrefs(html())).toEqual([
      `${FILE_LINK_PREFIX}${encodeURIComponent('/tmp/out/report.html')}`,
    ]);
  });

  describe('names relative to the worktree', () => {
    const fileLink = (path: string) => `${FILE_LINK_PREFIX}${encodeURIComponent(path)}`;
    const filesOf = (found: Record<string, string>) => {
      const asked: string[] = [];
      const files: ChatFiles = {
        find: (name) => {
          asked.push(name);
          return found[name];
        },
      };
      return { files, asked };
    };

    it('links names a lookup found, in text and inline code, keeping their line', () => {
      const { files } = filesOf({
        'random.html': 'random.html',
        'src/app.ts': 'src/app.ts',
        'notes.md': 'docs/notes.md',
        '.env': '.env',
        '.github/workflows/ci.yml': '.github/workflows/ci.yml',
      });
      const html = renderChatMarkdown(
        'Open random.html, then `src/app.ts:12` and ./notes.md. Set .env in `.github/workflows/ci.yml`.',
        files,
      );
      expect(hrefs(html)).toEqual([
        fileLink('random.html'),
        fileLink('src/app.ts:12'),
        fileLink('docs/notes.md'),
        fileLink('.env'),
        fileLink('.github/workflows/ci.yml'),
      ]);
      const root = document.createElement('div');
      root.innerHTML = html;
      expect([...root.querySelectorAll('a')].map((link) => link.innerHTML)).toEqual([
        'random.html',
        '<code>src/app.ts:12</code>',
        './notes.md',
        '.env',
        '<code>.github/workflows/ci.yml</code>',
      ]);
    });

    it('leaves names no lookup found, and names inside words and URLs, as text', () => {
      const { files, asked } = filesOf({ 'b.html': 'b.html' });
      const html = renderChatMarkdown(
        'Node.js and `props.task`, xb.html, a.b.html, https://example.com/b.html, ../b.html, .../b.html',
        files,
      );
      expect(hrefs(html)).toEqual(['https://example.com/b.html']);
      expect(asked).toEqual(expect.arrayContaining(['Node.js', 'props.task']));
    });

    it('links nothing relative without a lookup, as on the phone', () => {
      expect(hrefs(renderChatMarkdown('Open random.html'))).toEqual([]);
    });

    it('links a name once its lookup finds the file, after highlighting too', async () => {
      const [found, setFound] = createSignal<string | undefined>();
      const files: ChatFiles = {
        find: (name) => (name === 'random.html' ? found() : undefined),
      };
      const source = 'Open random.html\n\n```ts\nconst a = 1;\n```';
      const html = createRoot(() =>
        createChatMarkdown(
          () => source,
          () => false,
          files,
        ),
      );
      await vi.waitFor(() => expect(html()).toContain('shiki-block'));
      expect(hrefs(html())).toEqual([]);
      setFound('random.html');
      await vi.waitFor(() => expect(hrefs(html())).toEqual([fileLink('random.html')]));
      expect(html()).toContain('shiki-block');
    });
  });

  it('renders an unclosed code fence mid-stream without swallowing earlier text', () => {
    const html = renderChatMarkdown('Run this:\n\n```sh\nnpm test');
    expect(html).toContain('Run this:');
    expect(html).toMatch(/<pre><code[^>]*>npm test/);
  });

  it('shows raw HTML from the agent as text, keeping only line breaks', () => {
    const html = renderChatMarkdown(
      '<div style="position:fixed;inset:0">Click</div>\n\nA <span id="x">tag</span> | a<br>b',
    );
    expect(html).not.toMatch(/<(div|span)\b/);
    expect(html).toContain('&lt;div style="position:fixed;inset:0"&gt;');
    expect(html).toContain('&lt;span id="x"&gt;tag&lt;/span&gt;');
    expect(html).toContain('a<br>b');
  });

  it('keeps raw HTML as text once code blocks are highlighted', async () => {
    const source = '<img src=x onerror=alert(1)>\n\n```ts\nconst a = 1;\n```';
    const html = createRoot(() =>
      createChatMarkdown(
        () => source,
        () => false,
      ),
    );
    await vi.waitFor(() => expect(html()).toContain('shiki-block'));
    expect(html()).not.toContain('<img');
    expect(html()).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  describe('while streaming', () => {
    afterEach(() => vi.useRealTimers());

    it('re-renders at most every 60ms and always lands on the latest text', () => {
      vi.useFakeTimers();
      const [text, setText] = createSignal('a');
      const [streaming, setStreaming] = createSignal(true);
      const html = createRoot(() => createChatMarkdown(text, streaming));
      setText('ab');
      expect(html()).toContain('ab');
      setText('abc');
      setText('abcd');
      expect(html()).not.toContain('abc');
      vi.advanceTimersByTime(60);
      expect(html()).toContain('abcd');
      setText('abcde');
      setStreaming(false);
      expect(html()).toContain('abcde');
    });

    it('links a name found while the text pauses mid-stream', () => {
      vi.useFakeTimers();
      const [found, setFound] = createSignal<string | undefined>();
      const files: ChatFiles = {
        find: (name) => (name === 'random.html' ? found() : undefined),
      };
      const [text, setText] = createSignal('a');
      const html = createRoot(() => createChatMarkdown(text, () => true, files));
      setText('Wrote');
      setText('Wrote random.html and');
      vi.advanceTimersByTime(60);
      expect(html()).toContain('random.html');
      expect(hrefs(html())).toEqual([]);
      setFound('random.html');
      vi.advanceTimersByTime(60);
      expect(hrefs(html())).toEqual([`${FILE_LINK_PREFIX}random.html`]);
    });
  });
});
