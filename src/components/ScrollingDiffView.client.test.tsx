import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '../lib/ipc';
import { LARGE_DIFF_FILE_THRESHOLD, LARGE_DIFF_LINE_THRESHOLD } from '../lib/diff-collapse';
import type { DiffLine, FileDiff } from '../lib/unified-diff-parser';
import { ReviewProvider } from './ReviewProvider';
import { ScrollingDiffView } from './ScrollingDiffView';

vi.mock('../lib/ipc', () => ({ invoke: vi.fn(() => new Promise(() => {})) }));
vi.mock('../store/tasks', () => ({ sendPrompt: vi.fn() }));
vi.mock('../lib/shiki-highlighter', () => ({
  highlightLines: vi.fn(() => new Promise(() => {})),
  detectLang: () => 'ts',
}));

const disposers: Array<() => void> = [];

afterEach(() => {
  while (disposers.length > 0) disposers.pop()?.();
  document.body.replaceChildren();
  vi.mocked(invoke).mockReset();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function file(path: string, changedLines: number): FileDiff {
  const lines: DiffLine[] = Array.from({ length: changedLines }, (_, i) => ({
    type: 'add' as const,
    content: `line ${i}`,
    oldLine: null,
    newLine: i + 1,
  }));
  return {
    path,
    status: 'M',
    binary: false,
    hunks: [{ oldStart: 1, oldCount: 0, newStart: 1, newCount: lines.length, lines }],
  };
}

function mount(files: FileDiff[], scrollToPath: string | null): HTMLElement {
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(
    render(
      () => (
        <ReviewProvider open compilePrompt={() => ''}>
          <ScrollingDiffView files={files} scrollToPath={scrollToPath} worktreePath="/wt" />
        </ReviewProvider>
      ),
      host,
    ),
  );
  return host;
}

/** Paths of the files that ended up rendering diff rows. */
function renderedFiles(host: HTMLElement): string[] {
  const paths = new Set<string>();
  for (const row of host.querySelectorAll('[data-line-type]')) {
    const path = row.getAttribute('data-file-path');
    if (path) paths.add(path);
  }
  return [...paths].sort();
}

/** Files whose surrounding context was fetched over IPC. */
function contextFetchedFiles(): Set<string> {
  const paths = new Set<string>();
  for (const call of vi.mocked(invoke).mock.calls) {
    const args = call[1] as { filePath?: string } | undefined;
    if (args?.filePath) paths.add(args.filePath);
  }
  return paths;
}

describe('ScrollingDiffView large-diff collapsing', () => {
  it('forgets removed sections and preserves the replacement for the same path', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    const [files, setFiles] = createSignal([file('a.ts', 1)]);
    const [target, setTarget] = createSignal<string | null>(null);
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <ReviewProvider open compilePrompt={() => ''}>
            <ScrollingDiffView files={files()} scrollToPath={target()} worktreePath="/wt" />
          </ReviewProvider>
        ),
        host,
      ),
    );
    const section = () => host.firstElementChild?.firstElementChild;
    const removed = section();
    if (!(removed instanceof HTMLElement)) throw new Error('Missing file section');
    const removedBounds = vi.spyOn(removed, 'getBoundingClientRect');

    setFiles([file('a.ts', 2)]);
    const replacement = section();
    if (!(replacement instanceof HTMLElement)) throw new Error('Missing replacement section');
    expect(replacement).not.toBe(removed);
    const replacementBounds = vi.spyOn(replacement, 'getBoundingClientRect');
    setTarget('a.ts');
    while (frames.length > 0) frames.shift()?.(0);
    expect(removedBounds).not.toHaveBeenCalled();
    expect(replacementBounds).toHaveBeenCalledTimes(1);

    setTarget(null);
    setFiles([file('b.ts', 1)]);
    expect(replacement.isConnected).toBe(false);
    setTarget('a.ts');
    while (frames.length > 0) frames.shift()?.(0);
    expect(replacementBounds).toHaveBeenCalledTimes(1);
  });

  it('renders rows for the target file only when the diff is long', () => {
    const host = mount(
      [file('a.ts', LARGE_DIFF_LINE_THRESHOLD + 1), file('b.ts', 20), file('c.ts', 20)],
      'b.ts',
    );
    expect(renderedFiles(host)).toEqual(['b.ts']);
  });

  it('renders rows for the target file only when the diff is wide but shallow', () => {
    const files = Array.from({ length: LARGE_DIFF_FILE_THRESHOLD + 1 }, (_, i) =>
      file(`f${i}.ts`, 2),
    );
    const host = mount(files, 'f5.ts');
    expect(renderedFiles(host)).toEqual(['f5.ts']);
  });

  it('does not fetch surrounding context for collapsed files', () => {
    mount([file('a.ts', LARGE_DIFF_LINE_THRESHOLD + 1), file('b.ts', 20)], 'b.ts');
    expect(contextFetchedFiles()).toEqual(new Set(['b.ts']));
  });

  it('renders every file when the diff is small', () => {
    const host = mount([file('a.ts', 10), file('b.ts', 10)], 'a.ts');
    expect(renderedFiles(host)).toEqual(['a.ts', 'b.ts']);
  });

  it('falls back to the first file when the target is not part of the diff', () => {
    const host = mount([file('a.ts', LARGE_DIFF_LINE_THRESHOLD + 1), file('b.ts', 20)], 'gone.ts');
    expect(renderedFiles(host)).toEqual(['a.ts']);
  });

  it('dims the other files at once when navigating, then fades them back after a painted frame', () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.push(callback);
      return frames.length;
    });
    const [target, setTarget] = createSignal<string | null>(null);
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <ReviewProvider open compilePrompt={() => ''}>
            <ScrollingDiffView
              files={[file('a.ts', 1), file('b.ts', 1)]}
              scrollToPath={target()}
              worktreePath="/wt"
            />
          </ReviewProvider>
        ),
        host,
      ),
    );
    const sections = host.firstElementChild?.children;
    const other = sections?.[0];
    if (!(other instanceof HTMLElement)) throw new Error('Missing file section');

    setTarget('b.ts');
    expect(other.style.opacity).toBe('0.25');
    expect(other.style.transition).toBe('none');

    frames.shift()?.(0);
    expect(other.style.opacity, 'still dimmed while the dimmed frame paints').toBe('0.25');
    while (frames.length > 0) frames.shift()?.(0);
    expect(other.style.opacity).toBe('1');
    expect(other.style.transition).toContain('opacity');
  });
});

describe('ScrollingDiffView hidden lines', () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const button = (host: HTMLElement, name: string) => {
    const found = [...host.querySelectorAll('button')].find((one) => one.textContent === name);
    if (!found) throw new Error(`No button "${name}"`);
    return found;
  };

  /** Shows a file of 60 lines with a change to line 30. */
  async function mountMiddleChange(): Promise<HTMLElement> {
    const content = Array.from({ length: 60 }, (_, i) => `line ${i + 1}\n`).join('');
    vi.mocked(invoke).mockResolvedValue({ oldContent: content, newContent: content });
    const line: DiffLine = { type: 'add', content: 'line 30', oldLine: null, newLine: 30 };
    const hunk = { oldStart: 30, oldCount: 0, newStart: 30, newCount: 1, lines: [line] };
    const host = mount([{ path: 'a.ts', status: 'M', binary: false, hunks: [hunk] }], null);
    await flush();
    return host;
  }

  it('shows them from the keyboard, which goes on from the first one', async () => {
    const host = await mountMiddleChange();
    const gap = button(host, 'Show 29 hidden lines');
    gap.focus();
    gap.click();
    await flush();
    expect(gap.isConnected).toBe(false);
    const first = host.querySelector('[data-new-line="1"]');
    expect(document.activeElement).toBe(first);

    button(host, 'Show 30 hidden lines').focus();
    expect(first?.hasAttribute('tabindex')).toBe(false);
  });

  it('leaves the focus where it went while they were loading', async () => {
    const host = await mountMiddleChange();
    const gap = button(host, 'Show 29 hidden lines');
    gap.focus();
    gap.click();
    const other = button(host, 'Show 30 hidden lines');
    other.focus();
    await flush();
    expect(gap.isConnected).toBe(false);
    expect(document.activeElement).toBe(other);
  });
});

describe('ScrollingDiffView images', () => {
  const PNG = 'data:image/png;base64,AAAA';
  const image = (path: string, status: FileDiff['status']): FileDiff => ({
    path,
    status,
    binary: true,
    hunks: [],
  });
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  it('shows a changed image inline and opens it full screen on click', async () => {
    vi.mocked(invoke).mockResolvedValue(PNG);
    const host = mount([image('assets/logo.png', 'A')], null);
    await flush();

    expect(invoke).toHaveBeenCalledWith('read_image_file', { filePath: '/wt/assets/logo.png' });
    const img = host.querySelector('img');
    expect(img?.getAttribute('src')).toBe(PNG);
    expect(host.textContent).not.toContain('cannot display diff');

    img?.closest('button')?.click();
    await flush();
    expect(document.querySelector('[aria-label="Image viewer"]')).not.toBeNull();
  });

  it('says why an image cannot be shown', async () => {
    vi.mocked(invoke).mockRejectedValue(
      new Error("Error invoking remote method 'read_image_file': Error: Image too large to view"),
    );
    const host = mount([image('big.png', 'M')], null);
    await flush();
    expect(host.textContent).toContain('Could not show image: Image too large to view');
  });

  it('does not read deleted images or other binary files from the worktree', () => {
    const host = mount([image('gone.png', 'D'), image('lib.so', 'A')], null);
    expect(invoke).not.toHaveBeenCalledWith('read_image_file', expect.anything());
    expect(host.textContent).toContain('Image deleted');
    expect(host.textContent).toContain('Binary file — cannot display diff');
  });

  it('does not read images from the live worktree for captured diffs', () => {
    const host = document.createElement('div');
    document.body.append(host);
    disposers.push(
      render(
        () => (
          <ReviewProvider open compilePrompt={() => ''}>
            <ScrollingDiffView
              files={[image('logo.png', 'A')]}
              scrollToPath={null}
              worktreePath="/wt"
              allowContextExpansion={false}
            />
          </ReviewProvider>
        ),
        host,
      ),
    );
    expect(invoke).not.toHaveBeenCalledWith('read_image_file', expect.anything());
    expect(host.textContent).toContain('Binary file — cannot display diff');
  });
});
