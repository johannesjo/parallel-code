import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { pathToFileURL } from 'url';

import { afterEach, describe, expect, it } from 'vitest';

import { removeFolder, removeFolderSync } from './remove-folder.js';

const tempDirs: string[] = [];

function makeTree(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'parallel-code-remove-folder-'));
  tempDirs.push(root);
  return root;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A small archive as Electron makes them for apps, which its own `fs` takes for a folder. */
function archive(): Buffer {
  const files = Buffer.from('{"files":{"a.js":{"size":4,"offset":"0"}}}'.padEnd(44));
  const sizes = Buffer.alloc(16);
  [4, files.length + 8, files.length + 4, files.length].forEach((n, i) =>
    sizes.writeUInt32LE(n, 4 * i),
  );
  return Buffer.concat([sizes, files, Buffer.from('1+1;')]);
}

/** Electron's executable, unless it was never started here: that is what downloads it. */
function electronPath(): string | undefined {
  const folder = path.resolve(import.meta.dirname, '../../node_modules/electron');
  try {
    const name = fs.readFileSync(path.join(folder, 'path.txt'), 'utf8');
    const file = path.join(folder, 'dist', name);
    return fs.existsSync(file) ? file : undefined;
  } catch {
    return undefined;
  }
}

describe.each(['removeFolder', 'removeFolderSync'] as const)('%s', (name) => {
  /** A folder with an app in it, read-only files and links that lead out of it. */
  function makeCheckout(): { root: string; outside: string; dir: string } {
    const [root, outside] = [makeTree(), makeTree()];
    fs.writeFileSync(path.join(outside, 'file'), 'x');
    const dir = path.join(root, 'checkout');
    const resources = path.join(dir, 'node_modules', 'electron', 'dist', 'resources');
    fs.mkdirSync(resources, { recursive: true });
    fs.writeFileSync(path.join(resources, 'default_app.asar'), archive());
    fs.writeFileSync(path.join(dir, 'read-only'), 'x', { mode: 0o444 });
    // Longer than the 260 characters that Windows takes by default, as in packages in packages.
    const deep = path.join(dir, ...Array.from({ length: 4 }, () => 'x'.repeat(90)));
    fs.mkdirSync(deep, { recursive: true });
    fs.writeFileSync(path.join(deep, 'file'), 'x');
    // Names that are not UTF-8, as in an old archive. Only Linux takes them as they are.
    if (process.platform === 'linux') {
      const folder = Buffer.concat([Buffer.from(dir), Buffer.from('/caf\xe9', 'latin1')]);
      fs.mkdirSync(folder);
      fs.writeFileSync(Buffer.concat([folder, Buffer.from('/men\xfc.txt', 'latin1')]), 'x');
    }
    fs.symlinkSync(outside, path.join(dir, 'node_modules', 'linked'), 'junction');
    fs.symlinkSync(path.join(root, 'nothing'), path.join(dir, 'dangling'), 'junction');
    return { root, outside, dir };
  }

  it('removes links, but not what they lead to', async () => {
    const { root, outside, dir } = makeCheckout();
    const remove = { removeFolder, removeFolderSync }[name];

    expect(await remove(dir)).toBeUndefined();
    // Gone already.
    expect(await remove(dir)).toBeUndefined();

    expect(fs.readdirSync(root)).toEqual([]);
    expect(fs.readdirSync(outside)).toEqual(['file']);
  });

  it('removes no more than the link where it is given one', async () => {
    const [root, outside] = [makeTree(), makeTree()];
    fs.writeFileSync(path.join(outside, 'file'), 'x');
    fs.symlinkSync(outside, path.join(root, 'linked'), 'junction');

    expect(
      await { removeFolder, removeFolderSync }[name](path.join(root, 'linked')),
    ).toBeUndefined();

    expect(fs.readdirSync(root)).toEqual([]);
    expect(fs.readdirSync(outside)).toEqual(['file']);
  });

  const electron = electronPath();
  it.skipIf(!electron)('does so in Electron, whose own fs differs', () => {
    const { root, outside, dir } = makeCheckout();
    const source = pathToFileURL(path.join(import.meta.dirname, 'remove-folder.ts')).href;
    const script = `import(${JSON.stringify(source)})
      .then((module) => module.${name}(${JSON.stringify(dir)}))
      .then((err) => console.log(process.versions.electron ? 'in Electron:' : 'elsewhere:', String(err)))`;
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '' };
    const said = execFileSync(electron ?? '', ['-e', script], { encoding: 'utf8', env });

    expect(said).toContain('in Electron: undefined');
    expect(fs.readdirSync(root)).toEqual([]);
    expect(fs.readdirSync(outside)).toEqual(['file']);
  });
});
