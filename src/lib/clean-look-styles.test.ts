import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(__dirname, '../styles.css'), 'utf8');

/** Every rule that names a Clean look, as its selector and its declarations. */
const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(([, selector = '', body = '']) => ({
    selector: selector.trim(),
    declarations: body
      .split(';')
      .map((declaration) => declaration.trim())
      .filter(Boolean),
  }))
  .filter(({ selector }) => /data-look\^?='clean/.test(selector));

describe('Clean look styles', () => {
  /* A custom theme keeps the look it was cloned from, and may bring a gradient as --bg.
     That paints the page, but it is not a colour: mixed into one, it voids the declaration
     (the veil behind dialogs was missing that way), and as the fill of a panel it starts
     over in each part of it (the New task form was striped that way). */
  it('takes the page colour from --task-panel-bg, because --bg can be a gradient', () => {
    const misused = rules.flatMap(({ selector, declarations }) =>
      declarations
        .filter((declaration) => declaration.includes('var(--bg)'))
        .map((declaration) => `${selector} { ${declaration} }`),
    );
    expect(misused).toEqual([]);
  });

  it.each(['clean', 'clean-light'])('gives pages and panels of %s the same colour', (look) => {
    const palette = rules.find(({ selector }) => selector === `html[data-look='${look}']`);
    const value = (name: string) =>
      palette?.declarations
        .find((declaration) => declaration.startsWith(`${name}:`))
        ?.split(':')[1];
    expect(value('--bg')).toMatch(/#[0-9a-f]{6}/);
    expect(value('--task-panel-bg')).toBe(value('--bg'));
  });

  /* Selection colours are inherited. A rule for every element makes the browser work one
     out for each, which doubled the time a focus change or a hover takes in a long chat.
     documents.css already has such a rule for a document, so Clean has to answer it. */
  it('sets the selection colour on the page and on documents only', () => {
    const selectors = rules.flatMap(({ selector }) => selector.split(/,\s*/));
    expect(selectors.filter((selector) => selector.includes('::selection'))).toEqual([
      "html[data-look^='clean']::selection",
      "html[data-look^='clean'] .docws-content ::selection",
    ]);
  });
});
