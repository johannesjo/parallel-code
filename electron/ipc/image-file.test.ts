import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { readImageDataUrl } from './image-file.js';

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

it('refuses an extension that names an Object.prototype member', async () => {
  const file = path.join(dir, 'notes.constructor');
  fs.writeFileSync(file, 'secret');
  await expect(readImageDataUrl(file)).rejects.toThrow('Only image files can be viewed');
});
