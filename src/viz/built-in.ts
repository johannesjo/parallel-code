import garden from './garden.html?raw';
import skyline from './skyline.html?raw';
import starMap3d from './star-map-3d/page.html?viz-page';
import starMap from './star-map.html?raw';
import village from './village.html?raw';
import type { VizPage } from './types';

/** Visualizations that ship with the app. They are trusted, and not kept in the user's state. */
export const BUILT_IN_PAGES: readonly VizPage[] = [
  { id: 'built-in:star-map', name: 'Star map', html: starMap, builtIn: true },
  { id: 'built-in:star-map-3d', name: 'Star map 3D', html: starMap3d, builtIn: true },
  { id: 'built-in:skyline', name: 'Skyline', html: skyline, builtIn: true },
  { id: 'built-in:garden', name: 'Garden', html: garden, builtIn: true },
  { id: 'built-in:village', name: 'Village', html: village, builtIn: true },
];

/**
 * Whether a page of the user's would pass for one that ships with the app. Its
 * name is all the question about acting on agents shows of it.
 */
export function isBuiltInName(name: string): boolean {
  const wanted = name.trim().toLowerCase();
  return BUILT_IN_PAGES.some((page) => page.name.toLowerCase() === wanted);
}

/** Every visualization on offer: the built-in ones, then the user's own. */
export function allVizPages(saved: readonly VizPage[]): VizPage[] {
  return [...BUILT_IN_PAGES, ...saved];
}

/** The visualization to show: the one last picked, or the first built-in one once that is gone. */
export function activeVizPage(saved: readonly VizPage[], activeId: string | null): VizPage {
  return allVizPages(saved).find((page) => page.id === activeId) ?? BUILT_IN_PAGES[0];
}
