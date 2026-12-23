/**
 * Takes an element's `title` away from the browser while the app shows it in its own tooltip.
 */

/**
 * The element whose `title` the browser would show for a pointer on `target`: the nearest one
 * that has the attribute, even an empty one, which means no tooltip.
 */
export function titleOwner(target: EventTarget | null): HTMLElement | null {
  for (let el = target instanceof Element ? target : null; el; el = el.parentElement) {
    // A frame's title only names it, and an SVG's <title> is left to the browser.
    if (el instanceof HTMLIFrameElement) return null;
    if (el instanceof SVGElement && [...el.children].some((child) => child.tagName === 'title'))
      return null;
    if (el instanceof HTMLElement && el.hasAttribute('title')) return el;
  }
  return null;
}

export interface HeldTitle {
  element: HTMLElement;
  /** What the title says now; null once the app has removed it. */
  text: () => string | null;
  /** Puts the title back as the app last wrote it. */
  release: () => void;
}

/**
 * Blanks `element`'s title until it is released. Blank rather than removed, or the browser would
 * go on to the title of an element around it. What the app writes meanwhile is kept for the
 * release: Solid writes an attribute only when its value changes, so it would not come again.
 */
export function holdTitle(element: HTMLElement): HeldTitle {
  let text: string | null = null;
  let standIn = standInFor(element);

  function take() {
    text = element.getAttribute('title');
    if (text) element.setAttribute('title', '');
    if (standIn && text) element.setAttribute(standIn, text);
    else if (standIn) element.removeAttribute(standIn);
  }

  function follow(records: MutationRecord[]) {
    // The app has something of its own to say there now.
    if (records.some((record) => record.attributeName === standIn)) standIn = null;
    if (records.some((record) => record.attributeName === 'title')) {
      take();
      observer.takeRecords(); // Its own writes.
    }
  }

  const observer = new MutationObserver(follow);
  take();
  observer.observe(element, { attributeFilter: ['title', 'aria-label', 'aria-description'] });

  return {
    element,
    text() {
      follow(observer.takeRecords());
      return text;
    },
    release() {
      follow(observer.takeRecords());
      observer.disconnect();
      if (standIn) element.removeAttribute(standIn);
      if (text) element.setAttribute('title', text);
    },
  };
}

/**
 * The attribute that tells screen readers what the blank title did: the name of an element that
 * has no other, else its description. Null where the app has written a description, or the title
 * only repeats the element's text, which the browser does not count as one.
 */
function standInFor(el: HTMLElement): 'aria-label' | 'aria-description' | null {
  if (!isNamed(el)) return 'aria-label';
  const described = el.hasAttribute('aria-describedby') || el.hasAttribute('aria-description');
  return described || el.title === el.textContent?.trim() ? null : 'aria-description';
}

/** The roles that an element's text names. Others, such as status, need a label or a title. */
const NAMED_BY_TEXT = new Set(
  'button link tab menuitem menuitemcheckbox menuitemradio option checkbox radio switch treeitem heading row cell gridcell columnheader rowheader'.split(
    ' ',
  ),
);

function isNamed(el: HTMLElement): boolean {
  if (el.hasAttribute('aria-labelledby') || el.getAttribute('aria-label')) return true;
  const role = el.getAttribute('role');
  if (role && !NAMED_BY_TEXT.has(role)) return false;
  // A field is named by its label, not by what it holds.
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLSelectElement ||
    el instanceof HTMLTextAreaElement
  )
    return !!el.labels?.length;
  return speaks(el);
}

function speaks(node: Node): boolean {
  if (node instanceof Text) return node.data.trim() !== '';
  if (!(node instanceof Element) || node.getAttribute('aria-hidden') === 'true') return false;
  if (!node.checkVisibility()) return false;
  if (node.getAttribute('aria-label') || node.getAttribute('alt')) return true;
  return [...node.childNodes].some(speaks);
}
