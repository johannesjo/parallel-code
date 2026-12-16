import { render } from 'solid-js/web';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setStore, store } from '../store/core';
import { showNotification } from '../store/notification';
import type { Task } from '../store/types';
import { offerVisualization, visualizationOffer } from '../store/visualization-offers';
import { VisualizationOfferCard } from './VisualizationOfferCard';

vi.mock('../store/notification', () => ({
  showNotification: vi.fn(),
  NOTIFICATION_ERROR_MS: 10_000,
}));

let dispose: (() => void) | undefined;
const button = (label: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === label);

beforeEach(() => {
  setStore({
    visualizations: [{ id: 'v1', name: 'Farm', html: '<p>old</p>' }],
    activeVisualizationId: null,
    showVisualizations: false,
    agents: { a1: { def: { name: 'Claude Code' } } },
    tasks: { t1: { id: 't1', name: 'Build a farm', agentIds: ['a1'] } },
  } as never);
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <VisualizationOfferCard task={store.tasks.t1 as Task} />, host);
});

afterEach(() => {
  dispose?.();
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

it('shows nothing until the task’s agent offers a page', () => {
  expect(document.body.textContent).toBe('');
});

it('names the page, its size and the page of the user’s it would replace', () => {
  offerVisualization('t1', { name: 'Farm', html: 'x'.repeat(42_000) });
  const card = document.querySelector('[aria-label="Visualization offered: Farm"]');
  expect(card?.textContent).toContain('Claude Code offers a page for Visualizations (41 KB).');
  expect(card?.textContent).toContain('It replaces your page “Farm”.');
});

it('warns of a page of the user’s with the same name added while the offer waits', () => {
  offerVisualization('t1', { name: 'Rain radar', html: '<p>rain</p>' });
  expect(document.body.textContent).not.toContain('It replaces');
  setStore('visualizations', (pages) => [...pages, { id: 'v2', name: 'Rain radar', html: '' }]);
  expect(document.body.textContent).toContain('It replaces your page “Rain radar”.');
});

it('adds the page on Add, then offers to open it', () => {
  offerVisualization('t1', { name: 'Rain radar', html: '<p>rain</p>' });
  button('Add to Visualizations')?.click();
  expect(store.visualizations.map((page) => page.name)).toEqual(['Farm', 'Rain radar']);
  expect(visualizationOffer('t1')).toBeUndefined();
  expect(document.body.textContent).toBe('');
  const [message, options] = vi.mocked(showNotification).mock.calls[0];
  expect(message).toBe('Added “Rain radar” to Visualizations');
  options?.action?.run();
  expect(store.showVisualizations).toBe(true);
});

it('drops the page on Dismiss', () => {
  offerVisualization('t1', { name: 'Rain radar', html: '<p>rain</p>' });
  button('Dismiss')?.click();
  expect(store.visualizations.map((page) => page.name)).toEqual(['Farm']);
  expect(visualizationOffer('t1')).toBeUndefined();
});

it('says why a page could not be added', () => {
  offerVisualization('t1', { name: 'Rain radar', html: '<p>rain</p>' });
  setStore(
    'visualizations',
    Array.from({ length: 12 }, (_, index) => ({ id: `v${index}`, name: `P${index}`, html: '' })),
  );
  button('Add to Visualizations')?.click();
  expect(showNotification).toHaveBeenCalledWith(
    'Could not add “Rain radar”: You can keep up to 12 visualizations. Remove one first.',
    { durationMs: 10_000 },
  );
  expect(button('Add to Visualizations')).toBeDefined();
});
