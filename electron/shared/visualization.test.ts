import { describe, expect, it } from 'vitest';
import { parseVisualizationOffer, VISUALIZATION_LIMITS } from './visualization.js';

const page = '<!doctype html><p>farm</p>';

describe('parseVisualizationOffer', () => {
  it('keeps the page as written and its name on one line', () => {
    expect(parseVisualizationOffer({ name: ' Rain\n radar ', html: page })).toEqual({
      name: 'Rain radar',
      html: page,
    });
  });

  it('refuses a name that is missing, too long or hides text, rather than cutting it', () => {
    expect(() => parseVisualizationOffer({ name: ' ', html: page })).toThrow(
      'name must not be empty.',
    );
    expect(() => parseVisualizationOffer({ name: 'x'.repeat(61), html: page })).toThrow(
      'name must be at most 60 characters.',
    );
    expect(() => parseVisualizationOffer({ name: 'Farm‮', html: page })).toThrow(
      'name must not contain control, bidi or other hidden characters.',
    );
  });

  it('refuses an empty page and one past the size a page is kept at', () => {
    expect(() => parseVisualizationOffer({ name: 'Farm', html: ' \n' })).toThrow(
      'html must not be empty.',
    );
    const big = 'x'.repeat(VISUALIZATION_LIMITS.htmlLength + 1);
    expect(() => parseVisualizationOffer({ name: 'Farm', html: big })).toThrow(
      'html must be at most 256000 characters (about 250 KB).',
    );
    expect(() => parseVisualizationOffer('Farm')).toThrow('{name, html}');
  });
});
