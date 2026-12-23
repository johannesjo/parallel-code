import { afterEach, describe, expect, it } from 'vitest';
import { holdTitle, titleOwner } from './native-title';

afterEach(() => document.body.replaceChildren());

/** Puts `html` on the page and finds its elements by id. */
function page(html: string): (id: string) => HTMLElement {
  document.body.innerHTML = html;
  return (id) => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`No #${id}`);
    return el;
  };
}

const mutationsSeen = () => new Promise((resolve) => setTimeout(resolve));

describe('titleOwner', () => {
  it('is the nearest element that has a title, even an empty one', () => {
    const at = page(`
      <div id="row" title="Row"><b id="name">Name</b>
        <button id="close" title="Close"><i id="icon"></i></button>
        <span id="quiet" title=""><i id="inside"></i></span>
      </div><p id="plain"></p>`);
    expect(titleOwner(at('name'))).toBe(at('row'));
    expect(titleOwner(at('icon'))).toBe(at('close'));
    expect(titleOwner(at('inside'))).toBe(at('quiet'));
    expect(titleOwner(at('plain'))).toBeNull();
    expect(titleOwner(document)).toBeNull();
  });

  it('leaves frames, and icons with a <title> of their own, to the browser', () => {
    const at = page(`
      <div title="Row">
        <svg><title>Snoozed</title><g><path id="named"></path></g></svg>
        <svg><path id="unnamed"></path></svg>
      </div>`);
    expect(titleOwner(at('named'))).toBeNull();
    expect(titleOwner(at('unnamed'))?.title).toBe('Row');

    const answer = document.createElement('div');
    answer.title = 'Row';
    answer.append(document.createElement('iframe'));
    expect(titleOwner(answer.firstChild)).toBeNull();
  });
});

describe('holdTitle', () => {
  it('blanks the title until the release', () => {
    const el = page('<button id="b" title="Close">x</button>')('b');
    const held = holdTitle(el);
    expect(el.getAttribute('title')).toBe('');
    expect(held.text()).toBe('Close');
    held.release();
    expect(el.outerHTML).toBe('<button id="b" title="Close">x</button>');
  });

  it('takes over what the app writes meanwhile, and puts that back', async () => {
    const el = page('<button id="b" title="Play">x</button>')('b');
    const held = holdTitle(el);
    el.setAttribute('title', 'Pause');
    await mutationsSeen();
    expect(el.getAttribute('title')).toBe('');
    expect(held.text()).toBe('Pause');
    // The browser reports a change only after the code that made it has run.
    el.setAttribute('title', 'Resume');
    expect(held.text()).toBe('Resume');
    el.setAttribute('title', 'Stop');
    held.release();
    expect(el.title).toBe('Stop');
  });

  it('puts nothing back when the app has removed or emptied the title', async () => {
    const at = page('<i id="removed" title="Failed"></i><i id="emptied" title="Failed"></i>');
    const removed = holdTitle(at('removed'));
    const emptied = holdTitle(at('emptied'));
    at('removed').removeAttribute('title');
    at('emptied').setAttribute('title', '');
    await mutationsSeen();
    expect([removed.text(), emptied.text()]).toEqual([null, '']);
    const asTheAppLeftIt = '<i id="removed"></i><i id="emptied" title=""></i>';
    expect(document.body.innerHTML).toBe(asTheAppLeftIt);
    removed.release();
    emptied.release();
    expect(document.body.innerHTML).toBe(asTheAppLeftIt);
  });

  it('puts the title back on an element that left the page, which may return to it', () => {
    const el = page('<button id="b" title="Close">x</button>')('b');
    const held = holdTitle(el);
    el.remove();
    held.release();
    expect(el.title).toBe('Close');
  });
});

describe('what screen readers get while the title is blank', () => {
  it.each([
    ['an icon button', '<button id="el" title="Close"><svg></svg></button>'],
    [
      'a glyph hidden from them',
      '<button id="el" title="Close"><b aria-hidden="true">x</b></button>',
    ],
    [
      'a button without room for its text',
      '<button id="el" title="Close"><b style="display: none">Close</b></button>',
    ],
    ['a field, whatever it holds', '<select id="el" title="Close"><option>One</option></select>'],
    ['a status, whatever it says', '<span id="el" role="status" title="Close">Saved</span>'],
  ])('names %s that only its title names', (_what, html) => {
    const el = page(html)('el');
    const held = holdTitle(el);
    expect(el.getAttribute('aria-label')).toBe('Close');
    el.setAttribute('title', 'Reopen');
    expect(held.text()).toBe('Reopen');
    expect(el.getAttribute('aria-label')).toBe('Reopen');
    held.release();
    expect(el.hasAttribute('aria-label')).toBe(false);
  });

  it.each([
    ['its text', '<button id="el" title="Why"><b>Merge</b></button>'],
    ['a label', '<label>Merge <input id="el" title="Why"></label>'],
    ['aria-label', '<button id="el" title="Why" aria-label="Merge"></button>'],
    ['a named icon', '<button id="el" title="Why"><img alt="Merge"></button>'],
  ])('describes an element that has a name from %s', (_what, html) => {
    const el = page(html)('el');
    const held = holdTitle(el);
    expect(el.getAttribute('aria-description')).toBe('Why');
    held.release();
    expect(el.title).toBe('Why');
    expect(el.hasAttribute('aria-description')).toBe(false);
  });

  it.each([
    ['has its own', '<button id="el" title="Why" aria-describedby="note">Merge</button>'],
    ['has a title that repeats its text', '<span id="el" title="Merge"> <b>Merge</b> </span>'],
  ])('adds no description where an element %s', (_what, html) => {
    const el = page(html)('el');
    const held = holdTitle(el);
    expect(el.hasAttribute('aria-description')).toBe(false);
    held.release();
    expect(el.outerHTML).toBe(html);
  });

  it('leaves a name alone that the app gives the element meanwhile', async () => {
    const el = page('<button id="el" title="Close"></button>')('el');
    const held = holdTitle(el);
    el.setAttribute('aria-label', 'Close tour');
    await mutationsSeen();
    el.setAttribute('title', 'Close it');
    held.release();
    expect(el.getAttribute('aria-label')).toBe('Close tour');
    expect(el.title).toBe('Close it');
  });
});
