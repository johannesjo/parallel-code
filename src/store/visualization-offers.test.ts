import { beforeEach, describe, expect, it } from 'vitest';
import { setStore, store } from './core';
import {
  answerVisualizationOffer,
  offerVisualization,
  visualizationOffer,
} from './visualization-offers';

const farm = { name: 'Farm', html: '<p>farm</p>' };
const page = (index: number) => ({ id: `v${index}`, name: `Page ${index}`, html: '<p></p>' });

beforeEach(() => {
  setStore({
    visualizations: [],
    activeVisualizationId: null,
    tasks: {
      t1: { id: 't1', name: 'Build a farm' },
      t2: { id: 't2', name: 'Closing', closingStatus: 'closing' },
    },
  } as never);
  answerVisualizationOffer('t1', false);
});

describe('a visualization an agent offers', () => {
  it('waits on its task for the user, and adds nothing yet', () => {
    const result = offerVisualization('t1', farm);
    expect(result).toMatchObject({ status: 'waiting', name: 'Farm' });
    expect(result.message).toContain('Nothing was added yet');
    expect(visualizationOffer('t1')).toMatchObject({ name: 'Farm' });
    expect(store.visualizations).toEqual([]);
  });

  it('is replaced by the task’s next offer', () => {
    offerVisualization('t1', farm);
    offerVisualization('t1', { name: 'Farm 2', html: '<p>two</p>' });
    expect(visualizationOffer('t1')).toMatchObject({ name: 'Farm 2', html: '<p>two</p>' });
  });

  it('is added when the user says so, shown, and not allowed to act yet', () => {
    setStore('visualizations', [{ ...page(1), name: 'Farm', grantedDigest: 'abc' }]);
    offerVisualization('t1', farm);
    const id = answerVisualizationOffer('t1', true);
    expect(store.visualizations).toEqual([{ id, name: 'Farm', html: '<p>farm</p>' }]);
    expect(store.activeVisualizationId).toBe(id);
    expect(visualizationOffer('t1')).toBeUndefined();
  });

  it('is dropped without a trace when the user dismisses it', () => {
    offerVisualization('t1', farm);
    expect(answerVisualizationOffer('t1', false)).toBeUndefined();
    expect(visualizationOffer('t1')).toBeUndefined();
    expect(store.visualizations).toEqual([]);
  });

  it('is refused from a task that is gone or closing, and under a built-in page’s name', () => {
    expect(() => offerVisualization('gone', farm)).toThrow('Task not available.');
    expect(() => offerVisualization('t2', farm)).toThrow('Task not available.');
    expect(() => offerVisualization('__proto__', farm)).toThrow('Task not available.');
    expect(() => offerVisualization('t1', { name: 'star MAP', html: '<p></p>' })).toThrow(
      '"star MAP" is the name of a built-in visualization. Choose another name.',
    );
    expect(visualizationOffer('t1')).toBeUndefined();
  });

  it('is refused once the user keeps 12 pages, unless it replaces one of them', () => {
    setStore(
      'visualizations',
      Array.from({ length: 12 }, (_, index) => page(index + 1)),
    );
    expect(() => offerVisualization('t1', farm)).toThrow(
      'The user already keeps 12 visualizations. Ask them to remove one, or save under the name of one to replace it.',
    );
    expect(offerVisualization('t1', { name: 'Page 3', html: '<p>3</p>' }).status).toBe('waiting');
  });

  it('says why it could not be added once the pages filled up while it waited', () => {
    offerVisualization('t1', farm);
    setStore(
      'visualizations',
      Array.from({ length: 12 }, (_, index) => page(index + 1)),
    );
    expect(() => answerVisualizationOffer('t1', true)).toThrow(
      'You can keep up to 12 visualizations. Remove one first.',
    );
    // Still there, so the user can make room and add it after all.
    expect(visualizationOffer('t1')).toMatchObject({ name: 'Farm' });
  });
});
