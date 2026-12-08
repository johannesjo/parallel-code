import { afterEach, expect, it } from 'vitest';
import { setStore } from './core';
import { matchProject } from './tasks';

afterEach(() => setStore('projects', []));

it.each(['C:\\code\\app', '/code/app', '/code/app/'])(
  'finds the project for a repository by its folder: %s',
  (path) => {
    setStore('projects', [{ id: 'p1', name: 'App', path, color: '#000' }]);
    expect(matchProject('App')).toBe('p1');
  },
);
