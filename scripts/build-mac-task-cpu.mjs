import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { platform } from 'node:process';

if (platform === 'darwin') {
  mkdirSync('dist-electron/task-cpu', { recursive: true });
  execFileSync(
    'xcrun',
    [
      'clang++',
      '-std=c++17',
      '-Wall',
      '-Wextra',
      '-Werror',
      '-O2',
      '-arch',
      'arm64',
      '-arch',
      'x86_64',
      '-mmacosx-version-min=13.0',
      'electron/task-cpu/mac-helper.cpp',
      '-o',
      'dist-electron/task-cpu/mac-helper',
    ],
    { stdio: 'inherit' },
  );
}
