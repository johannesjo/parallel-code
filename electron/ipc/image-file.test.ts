import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { imageFileExists, listSiblingImageNames, readImageDataUrl } from './image-file.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'image-file-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it('reads an image as a data URL typed by its extension', async () => {
  const file = path.join(dir, 'shot.JPG');
  fs.writeFileSync(file, Buffer.from([1, 2, 3]));
  await expect(readImageDataUrl(file)).resolves.toBe('data:image/jpeg;base64,AQID');
});

it('types SVG so the viewer renders it as an image', async () => {
  const file = path.join(dir, 'icon.svg');
  fs.writeFileSync(file, '<svg/>');
  await expect(readImageDataUrl(file)).resolves.toBe('data:image/svg+xml;base64,PHN2Zy8+');
});

it('refuses files that are not images, even when they exist', async () => {
  const file = path.join(dir, 'notes.txt');
  fs.writeFileSync(file, 'secret');
  await expect(readImageDataUrl(file)).rejects.toThrow('Only image files can be viewed');
});

it('refuses a folder named like an image', async () => {
  const folder = path.join(dir, 'assets.png');
  fs.mkdirSync(folder);
  await expect(readImageDataUrl(folder)).rejects.toThrow('Not a file');
});

it('refuses an image over 25 MB', async () => {
  const file = path.join(dir, 'huge.png');
  fs.writeFileSync(file, '');
  fs.truncateSync(file, 25 * 1024 * 1024 + 1);
  await expect(readImageDataUrl(file)).rejects.toThrow('max 25 MB');
});

it('names a missing file plainly', async () => {
  const file = path.join(dir, 'gone.png');
  await expect(readImageDataUrl(file)).rejects.toThrow(`File not found: ${file}`);
});

it('never touches a network path, which Windows would connect to', async () => {
  for (const file of ['//evil.example/share/x.png', '/\\evil.example\\share\\x.png']) {
    await expect(readImageDataUrl(file)).rejects.toThrow('network paths');
  }
});

it('finds an image file, but not a missing one, a folder or another kind of file', async () => {
  fs.writeFileSync(path.join(dir, 'shot.png'), '');
  fs.writeFileSync(path.join(dir, 'notes.txt'), '');
  fs.mkdirSync(path.join(dir, 'assets.png'));
  await expect(imageFileExists(path.join(dir, 'shot.png'))).resolves.toBe(true);
  for (const name of ['gone.png', 'no-folder/gone.png', 'shot.png/inside.png', 'assets.png'])
    await expect(imageFileExists(path.join(dir, name)), name).resolves.toBe(false);
  await expect(imageFileExists(path.join(dir, 'notes.txt'))).resolves.toBe(false);
});

it('refuses to look for an image on a network path', async () => {
  await expect(imageFileExists('//example.invalid/share/a.png')).rejects.toThrow('network paths');
});

it('refuses an extension that names an Object.prototype member', async () => {
  const file = path.join(dir, 'notes.constructor');
  fs.writeFileSync(file, 'secret');
  await expect(readImageDataUrl(file)).rejects.toThrow('Only image files can be viewed');
});

it('lists neighboring images by natural filename order, without recursing', async () => {
  for (const name of ['shot10.png', 'shot2.JPG', 'shot1.webp', 'shot..png', 'notes.txt'])
    fs.writeFileSync(path.join(dir, name), '');
  fs.mkdirSync(path.join(dir, 'folder.png'));
  fs.writeFileSync(path.join(dir, 'folder.png', 'nested.png'), '');
  await expect(listSiblingImageNames(path.join(dir, 'shot2.JPG'))).resolves.toEqual([
    'shot1.webp',
    'shot2.JPG',
    'shot10.png',
  ]);
});

it('refuses to list images over a network path', async () => {
  await expect(listSiblingImageNames('//example.invalid/share/shot.png')).rejects.toThrow(
    'network paths',
  );
});

describe.skipIf(process.platform === 'win32')('links', () => {
  it('refuses a link to a network path without following it', async () => {
    const link = path.join(dir, 'pic.png');
    fs.symlinkSync('//example.invalid/share/pic.png', link);
    await expect(readImageDataUrl(link)).rejects.toThrow('network paths');
    await expect(imageFileExists(link)).rejects.toThrow('network paths');
  });

  it('refuses an image in a folder that links to a network path', async () => {
    fs.symlinkSync('//example.invalid/share', path.join(dir, 'shots'));
    await expect(readImageDataUrl(path.join(dir, 'shots', 'pic.png'))).rejects.toThrow(
      'network paths',
    );
    await expect(listSiblingImageNames(path.join(dir, 'shots', 'pic.png'))).rejects.toThrow(
      'network paths',
    );
  });

  it('refuses a network path a link reaches through another link', async () => {
    fs.symlinkSync('//example.invalid/share', path.join(dir, 'remote'));
    fs.symlinkSync('remote/pic.png', path.join(dir, 'latest.png'));
    await expect(readImageDataUrl(path.join(dir, 'latest.png'))).rejects.toThrow('network paths');
  });

  it('reads an image through local links, relative and absolute', async () => {
    fs.mkdirSync(path.join(dir, 'real-shots'));
    fs.writeFileSync(path.join(dir, 'real-shots', 'a.png'), Buffer.from([1, 2, 3]));
    fs.symlinkSync('real-shots', path.join(dir, 'shots'));
    fs.symlinkSync('shots/a.png', path.join(dir, 'latest.png'));
    fs.symlinkSync(path.join(dir, 'latest.png'), path.join(dir, 'pinned.png'));
    await expect(readImageDataUrl(path.join(dir, 'pinned.png'))).resolves.toBe(
      'data:image/png;base64,AQID',
    );
  });

  it("applies a link's .. to where the link before it leads, as the OS does", async () => {
    fs.mkdirSync(path.join(dir, 'real', 'sub'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'real', 'pic.png'), Buffer.from([1, 2, 3]));
    // What reading `shots/..` as text instead would find.
    fs.writeFileSync(path.join(dir, 'pic.png'), Buffer.from([9]));
    fs.symlinkSync(path.join('real', 'sub'), path.join(dir, 'shots'));
    fs.symlinkSync('shots/../pic.png', path.join(dir, 'latest.png'));
    await expect(readImageDataUrl(path.join(dir, 'latest.png'))).resolves.toBe(
      'data:image/png;base64,AQID',
    );
  });

  it('names the file plainly when a link dangles', async () => {
    const link = path.join(dir, 'pic.png');
    fs.symlinkSync('gone.png', link);
    await expect(readImageDataUrl(link)).rejects.toThrow(`File not found: ${link}`);
  });

  it('refuses links that loop', async () => {
    fs.symlinkSync('b.png', path.join(dir, 'a.png'));
    fs.symlinkSync('a.png', path.join(dir, 'b.png'));
    await expect(readImageDataUrl(path.join(dir, 'a.png'))).rejects.toThrow('Too many links');
  });
});
