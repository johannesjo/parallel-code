import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHtmlPageServer } from './server.js';

let dir: string;
let outside: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'html-page-'));
  outside = mkdtempSync(path.join(os.tmpdir(), 'html-page-outside-'));
  writeFileSync(path.join(dir, 'recap.html'), '<!doctype html><main id="app"></main>');
  mkdirSync(path.join(dir, 'assets'));
  writeFileSync(path.join(dir, 'assets', 'chart.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(path.join(dir, 'assets', 'style.css'), 'main { color: red }');
  writeFileSync(path.join(dir, '.env'), 'TOKEN=x');
  mkdirSync(path.join(dir, '.git'));
  writeFileSync(path.join(dir, '.git', 'notes.txt'), 'private');
  writeFileSync(path.join(dir, 'key.pem'), 'private');
  writeFileSync(path.join(outside, 'secret.txt'), 'private');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

async function served(relative: string) {
  const server = createHtmlPageServer();
  const url = await server.open(path.join(dir, 'recap.html'));
  return server.handle(new Request(new URL(relative, url)));
}

describe('viewed HTML pages', () => {
  it('opens a page at an address of its own folder', async () => {
    const url = await createHtmlPageServer().open(path.join(dir, 'recap.html'));
    expect(url).toMatch(/^pc-page:\/\/[0-9a-f-]{36}\/recap\.html$/);
  });

  it('gives pages in one folder one origin, and other folders another', async () => {
    const server = createHtmlPageServer();
    writeFileSync(path.join(dir, 'other.html'), '<p>');
    writeFileSync(path.join(outside, 'page.html'), '<p>');
    const a = new URL(await server.open(path.join(dir, 'recap.html'))).host;
    expect(new URL(await server.open(path.join(dir, 'other.html'))).host).toBe(a);
    expect(new URL(await server.open(path.join(outside, 'page.html'))).host).not.toBe(a);
  });

  it('refuses to open a file that is not a page', async () => {
    await expect(
      createHtmlPageServer().open(path.join(dir, 'assets', 'style.css')),
    ).rejects.toThrow('Only HTML files');
  });

  it('refuses a hidden page, which it would never serve', async () => {
    writeFileSync(path.join(dir, '.draft.html'), '<p>draft</p>');
    await expect(createHtmlPageServer().open(path.join(dir, '.draft.html'))).rejects.toThrow(
      /hidden/i,
    );
  });

  it('refuses a page that links to one in another folder', async () => {
    writeFileSync(path.join(outside, 'page.html'), '<p>elsewhere</p>');
    symlinkSync(path.join(outside, 'page.html'), path.join(dir, 'linked.html'));
    await expect(createHtmlPageServer().open(path.join(dir, 'linked.html'))).rejects.toThrow(
      /another folder/,
    );
  });

  it('serves the page with the bridge after its doctype, under a no-network policy', async () => {
    const response = await served('recap.html');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    const policy = response.headers.get('content-security-policy') ?? '';
    expect(policy).toContain("default-src 'none'");
    expect(policy).not.toMatch(/https?:|\*/);
    const page = await response.text();
    expect(page.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(page.endsWith('<main id="app"></main>')).toBe(true);
  });

  it('serves images and stylesheets next to the page', async () => {
    const image = await served('assets/chart.png');
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toBe('image/png');
    expect(image.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    );
    const sheet = await served('assets/style.css');
    expect(await sheet.text()).toBe('main { color: red }');
  });

  it('refuses hidden files, files pages are not built from, and missing files', async () => {
    expect((await served('.env')).status).toBe(403);
    expect((await served('.git/notes.txt')).status).toBe(403);
    expect((await served('%2Eenv')).status).toBe(403);
    expect((await served('key.pem')).status).toBe(403);
    expect((await served('missing.png')).status).toBe(404);
    expect((await served('assets')).status).toBe(403);
  });

  it('keeps a page inside its folder', async () => {
    // URL parsing folds "../" away; an encoded one survives it as a single name.
    expect((await served('../secret.txt')).status).toBe(404);
    expect((await served('..%2F..%2Fsecret.txt')).status).toBe(403);
    symlinkSync(path.join(outside, 'secret.txt'), path.join(dir, 'linked.txt'));
    expect((await served('linked.txt')).status).toBe(403);
    symlinkSync(outside, path.join(dir, 'linked-dir'));
    expect((await served('linked-dir/secret.txt')).status).toBe(403);
  });

  it('serves nothing under an origin it never granted', async () => {
    const server = createHtmlPageServer();
    await server.open(path.join(dir, 'recap.html'));
    const response = await server.handle(
      new Request('pc-page://00000000-0000-4000-8000-000000000000/recap.html'),
    );
    expect(response.status).toBe(404);
  });
});
