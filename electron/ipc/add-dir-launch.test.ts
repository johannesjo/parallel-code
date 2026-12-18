import { describe, expect, it } from 'vitest';
import { withAddDirMemory, withoutMissingAddDirs } from './add-dir-launch.js';

const KEY = 'CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD';

describe('withAddDirMemory', () => {
  it('makes Claude load CLAUDE.md from folders given with --add-dir', () => {
    expect(withAddDirMemory({ A: 'x' }, 'claude', ['--add-dir', '/web'])).toEqual({
      A: 'x',
      [KEY]: '1',
    });
    expect(withAddDirMemory({}, '/opt/bin/claude', ['--add-dir=/web'])[KEY]).toBe('1');
  });

  it("keeps the user's own value", () => {
    expect(withAddDirMemory({ [KEY]: '0' }, 'claude', ['--add-dir', '/web'])[KEY]).toBe('0');
  });

  it('leaves other launches alone', () => {
    expect(withAddDirMemory({}, 'claude', ['--chrome'])).toEqual({});
    expect(withAddDirMemory({}, 'codex', ['--add-dir', '/web'])).toEqual({});
  });
});

describe('withoutMissingAddDirs', () => {
  const exists = (dir: string) => dir !== '/gone';

  it('drops a folder Copilot would refuse to start over', () => {
    expect(
      withoutMissingAddDirs(
        '/usr/bin/copilot',
        ['--model', 'x', '--add-dir', '/gone', '--add-dir', '/web', '--yolo'],
        exists,
      ),
    ).toEqual(['--model', 'x', '--add-dir', '/web', '--yolo']);
  });

  it('leaves agents that start without the folder alone', () => {
    // Claude's flag takes a list: dropping one value could turn the next into a prompt.
    const args = ['--add-dir', '/gone', '--add-dir', '/web'];
    expect(withoutMissingAddDirs('claude', args, exists)).toEqual(args);
    expect(withoutMissingAddDirs('codex', args, exists)).toEqual(args);
  });
});
