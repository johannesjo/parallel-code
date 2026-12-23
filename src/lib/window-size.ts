import { createSignal } from 'solid-js';

// A plain accessor where there is no window (backend tests), as in os-appearance.ts.
function windowMatches(media: string): () => boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => false;
  const query = window.matchMedia(media);
  const [matches, setMatches] = createSignal(query.matches);
  query.addEventListener('change', (e) => setMatches(e.matches));
  return matches;
}

/** Too narrow for the sidebar: beside it, a task shown alone would lose its second column. */
export const windowIsNarrow = windowMatches('(width < 1120px)');
