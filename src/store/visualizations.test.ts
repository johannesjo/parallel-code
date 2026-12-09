import { beforeEach, describe, expect, it } from 'vitest';
import { setStore, store } from './core';
import {
  allowVisualizationActions,
  openVisualizationsStopped,
  removeVisualization,
  restoreVisualizations,
  saveVisualization,
  setActiveVisualization,
  takeVisualizationsStopped,
  toggleVisualizations,
} from './visualizations';

beforeEach(() => {
  setStore({ visualizations: [], activeVisualizationId: null, showVisualizations: false });
});

describe('visualizations', () => {
  it('opens and closes the view', () => {
    toggleVisualizations(true);
    expect(store.showVisualizations).toBe(true);
    toggleVisualizations();
    expect(store.showVisualizations).toBe(false);
  });

  it('opens the view with its page stopped, for that one opening', () => {
    expect(takeVisualizationsStopped()).toBe(false);
    openVisualizationsStopped();
    expect(store.showVisualizations).toBe(true);
    expect(takeVisualizationsStopped()).toBe(true);
    expect(takeVisualizationsStopped()).toBe(false);
  });

  it('keeps an added page and shows it', () => {
    const id = saveVisualization('  Farm  ', '<p>farm</p>');
    expect(store.visualizations).toEqual([{ id, name: 'Farm', html: '<p>farm</p>' }]);
    expect(store.activeVisualizationId).toBe(id);
  });

  it('replaces a page of the same name, and the new page has to be allowed again', () => {
    const first = saveVisualization('Farm', '<p>one</p>');
    allowVisualizationActions(first, 'digest-of-one');
    saveVisualization('City', '<p>city</p>');
    const second = saveVisualization('Farm', '<p>two</p>');
    expect(second).not.toBe(first);
    expect(store.visualizations.map((page) => [page.name, page.html, page.grantedDigest])).toEqual([
      ['City', '<p>city</p>', undefined],
      ['Farm', '<p>two</p>', undefined],
    ]);
    expect(store.activeVisualizationId).toBe(second);
  });

  it('records the permission on the page it was given to', () => {
    const farm = saveVisualization('Farm', '<p>farm</p>');
    saveVisualization('City', '<p>city</p>');
    allowVisualizationActions(farm, 'abc123');
    expect(store.visualizations.map((page) => page.grantedDigest)).toEqual(['abc123', undefined]);
  });

  it('refuses a page with no name, no content, or too much of it', () => {
    expect(() => saveVisualization('   ', '<p>x</p>')).toThrow('needs a name');
    expect(() => saveVisualization('Farm', '  ')).toThrow('empty');
    expect(() => saveVisualization('Farm', 'x'.repeat(256_001))).toThrow('too large');
    expect(store.visualizations).toEqual([]);
  });

  it('keeps at most twelve pages, but still lets one of them be replaced', () => {
    for (let n = 1; n <= 12; n++) saveVisualization(`Page ${n}`, '<p>x</p>');
    expect(() => saveVisualization('Page 13', '<p>x</p>')).toThrow('up to 12');
    saveVisualization('Page 3', '<p>new</p>');
    expect(store.visualizations).toHaveLength(12);
  });

  it('removes a page and falls back to the built-in one if it was showing', () => {
    const farm = saveVisualization('Farm', '<p>farm</p>');
    const city = saveVisualization('City', '<p>city</p>');
    removeVisualization(city);
    expect(store.visualizations.map((page) => page.id)).toEqual([farm]);
    expect(store.activeVisualizationId).toBeNull();

    setActiveVisualization(farm);
    removeVisualization('unknown');
    expect(store.activeVisualizationId).toBe(farm);
  });
});

describe('restoring saved visualizations', () => {
  it('keeps well-formed pages and drops the rest', () => {
    const page = { id: 'v1', name: 'Farm', html: '<p>farm</p>', grantedDigest: 'abc' };
    expect(
      restoreVisualizations([
        page,
        { id: 'v2', name: 'No page' },
        { id: 'v3', name: 'Huge', html: 'x'.repeat(256_001) },
        { id: 'v4', name: 'Plain', html: '<p>x</p>', builtIn: true, grantedDigest: 7 },
        'nonsense',
      ]),
    ).toEqual([page, { id: 'v4', name: 'Plain', html: '<p>x</p>' }]);
    expect(restoreVisualizations('nonsense')).toEqual([]);
  });

  it('keeps no more than twelve', () => {
    const many = Array.from({ length: 15 }, (_, n) => ({ id: `v${n}`, name: 'P', html: '<p>' }));
    expect(restoreVisualizations(many)).toHaveLength(12);
  });
});
