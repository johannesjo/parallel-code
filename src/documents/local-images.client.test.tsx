import { describe, expect, it, vi } from 'vitest';
import { imageRoot, localImagePath, watchLocalImages } from './local-images';

const ROOT = '/home/me/notes';

describe('localImagePath', () => {
  it('resolves a relative src against the document folder', () => {
    expect(localImagePath('img/chart.png', 'reports/q3.html', ROOT)).toBe(
      '/home/me/notes/reports/img/chart.png',
    );
    expect(localImagePath('../shared/logo%20dark.svg?v=2', 'reports/q3.html', ROOT)).toBe(
      '/home/me/notes/shared/logo dark.svg',
    );
    expect(localImagePath('/assets/a.png', 'reports/q3.html', ROOT)).toBe(
      '/home/me/notes/assets/a.png',
    );
  });

  it('leaves web, data and out-of-project sources alone', () => {
    expect(localImagePath('https://example.com/a.png', 'q3.html', ROOT)).toBeNull();
    expect(localImagePath('data:image/png;base64,AAAA', 'q3.html', ROOT)).toBeNull();
    expect(localImagePath('file:///etc/a.png', 'q3.html', ROOT)).toBeNull();
    expect(localImagePath('../../outside.png', 'q3.html', ROOT)).toBeNull();
    expect(localImagePath('', 'q3.html', ROOT)).toBeNull();
  });
});

describe('imageRoot', () => {
  it('is the project folder for a document in its own project', () => {
    expect(imageRoot({ path: ROOT })).toBe(ROOT);
  });

  it("is the original's folder for a quick edit, whose project holds only a copy", () => {
    expect(
      imageRoot({
        path: '/home/me/.config/parallel-code/quick-edits/b4be1e4e',
        quickEditSource: '/home/me/repo/.mockups/review/compare.html',
      }),
    ).toBe('/home/me/repo/.mockups/review');
    expect(
      imageRoot({ path: 'C:\\data\\copy', quickEditSource: 'C:\\work\\mock\\compare.html' }),
    ).toBe('C:\\work\\mock');
  });
});

describe('watchLocalImages', () => {
  it('swaps relative image sources for the file contents, now and on re-render', async () => {
    const container = document.createElement('div');
    container.innerHTML = '<p><img src="a.png"><img src="https://example.com/b.png"></p>';
    const read = vi.fn((path: string) => Promise.resolve(`data:image/png;base64,${path}`));
    const stop = watchLocalImages(container, {
      projectRoot: ROOT,
      documentPath: 'docs/page.html',
      read,
    });

    await vi.waitFor(() =>
      expect(container.querySelector('img')?.getAttribute('src')).toBe(
        'data:image/png;base64,/home/me/notes/docs/a.png',
      ),
    );
    expect(container.querySelectorAll('img')[1].getAttribute('src')).toBe(
      'https://example.com/b.png',
    );

    container.innerHTML = '<img src="sub/c.png">';
    await vi.waitFor(() =>
      expect(container.querySelector('img')?.getAttribute('src')).toBe(
        'data:image/png;base64,/home/me/notes/docs/sub/c.png',
      ),
    );
    expect(read).toHaveBeenCalledTimes(2);
    stop();
  });

  it('shows a re-rendered image at once and still picks up a changed file', async () => {
    const container = document.createElement('div');
    container.innerHTML = '<img src="a.png">';
    let version = 'v1';
    const read = vi.fn(() => Promise.resolve(`data:image/png;base64,${version}`));
    const stop = watchLocalImages(container, { projectRoot: ROOT, documentPath: 'p.html', read });
    await vi.waitFor(() =>
      expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,v1'),
    );

    version = 'v2';
    container.innerHTML = '<img src="a.png">';
    await Promise.resolve();
    // Before the read resolves the earlier contents are already in place.
    expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,v1');
    await vi.waitFor(() =>
      expect(container.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,v2'),
    );
    stop();
  });

  it('keeps the src as written when the file cannot be read', async () => {
    const container = document.createElement('div');
    container.innerHTML = '<img src="missing.png">';
    const read = vi.fn(() => Promise.reject(new Error('File not found')));
    const stop = watchLocalImages(container, { projectRoot: ROOT, documentPath: 'p.html', read });
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    expect(container.querySelector('img')?.getAttribute('src')).toBe('missing.png');
    stop();
  });
});
