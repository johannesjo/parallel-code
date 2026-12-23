import DOMPurify, { type DOMPurify as Purifier } from 'dompurify';

/**
 * One sanitize policy for markup the app did not write: document files, the
 * pages they render, and everything an agent prints. `style` is not confined
 * to the element it sits in, and the form controls can navigate the window the
 * app itself runs in, so neither survives. Without them a label's `for` can only
 * name one of the app's own controls, which a click on the label would press.
 * `data-lang` is the code renderer's own attribute, which DOMPurify would
 * otherwise drop.
 */
export const SANITIZE_UNTRUSTED = {
  ADD_ATTR: ['data-lang'],
  FORBID_ATTR: ['for'],
  FORBID_TAGS: ['style', 'title', 'form', 'input', 'button', 'textarea', 'select'],
};

/**
 * Rendered Markdown sits among the app's own elements, which the app finds by
 * class, `data-*`, `role`, `aria-modal` and id: a `dialog-overlay` class alone
 * takes on a full-window overlay's styling and turns the keyboard shortcuts off.
 * So Markdown keeps only the classes and data its renderers write, no roles or
 * modal flags, and ids under a prefix of their own; nor does it open a dialog.
 */
const MARKDOWN_CLASSES = new Set(['shiki-block', 'mermaid-block', 'md-table-scroll']);
export const SANITIZE_MARKDOWN = {
  ...SANITIZE_UNTRUSTED,
  ADD_ATTR: [...SANITIZE_UNTRUSTED.ADD_ATTR, 'data-mermaid'],
  ALLOW_DATA_ATTR: false,
  FORBID_ATTR: [...SANITIZE_UNTRUSTED.FORBID_ATTR, 'role', 'aria-modal'],
  FORBID_TAGS: [...SANITIZE_UNTRUSTED.FORBID_TAGS, 'dialog'],
  SANITIZE_NAMED_PROPS: true,
};

/**
 * What an inline `style` in rendered Markdown may keep: how text looks, never
 * where anything sits. Fixed or transformed markup could otherwise lay its own
 * text over the app, an approval button included. Highlighted code is colour
 * spans, so it keeps its colours.
 */
const TEXT_STYLE_PROPERTIES = new Set([
  'color',
  'background-color',
  'font-style',
  'font-weight',
  'text-decoration',
  'text-decoration-line',
  'text-decoration-color',
  'text-decoration-style',
]);
const PLAIN_STYLE_VALUE = /^[#\w\s.,%()+-]*$/;

/** The declarations of an inline style that only colour or weight text, or ''. */
export function textOnlyStyle(style: string): string {
  return style
    .split(';')
    .map((declaration) => {
      const colon = declaration.indexOf(':');
      const property = declaration.slice(0, colon).trim().toLowerCase();
      const value = declaration.slice(colon + 1).trim();
      return colon > 0 &&
        TEXT_STYLE_PROPERTIES.has(property) &&
        PLAIN_STYLE_VALUE.test(value) &&
        !/url\s*\(/i.test(value)
        ? `${property}:${value}`
        : '';
    })
    .filter(Boolean)
    .join(';');
}

/** What SANITIZE_NAMED_PROPS puts before every id in rendered Markdown, unless it is there already. */
export const MARKDOWN_ID_PREFIX = 'user-content-';
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const LOCAL_URL_RE = /url\(\s*['"]?#/gi;

function prefixedId(id: string): string {
  return id.startsWith(MARKDOWN_ID_PREFIX) ? id : MARKDOWN_ID_PREFIX + id;
}

/**
 * `value` with an inline SVG's references to its own parts, such as
 * `marker-end="url(#arrow)"` or a text path's `href="#curve"`, moved under the
 * prefix the ids they name get. A link's `#anchor` keeps its text:
 * `findAnchorTarget` looks under the prefix as well as for heading slugs.
 */
export function followPrefixedIds(
  element: Pick<Element, 'namespaceURI' | 'localName'>,
  attribute: string,
  value: string,
): string {
  if (element.namespaceURI !== SVG_NAMESPACE) return value;
  if (attribute === 'href' || attribute === 'xlink:href') {
    return element.localName !== 'a' && value.startsWith('#')
      ? `#${prefixedId(value.slice(1))}`
      : value;
  }
  return value.replace(LOCAL_URL_RE, (start: string, offset: number) =>
    value.startsWith(MARKDOWN_ID_PREFIX, offset + start.length)
      ? start
      : start + MARKDOWN_ID_PREFIX,
  );
}

/** The classes in `value` that the Markdown renderers write themselves, or ''. */
export function markdownClasses(value: string): string {
  return value
    .split(/\s+/)
    .filter((name) => MARKDOWN_CLASSES.has(name))
    .join(' ');
}

let markdownPurifier: Purifier | undefined;

/**
 * Sanitizes rendered Markdown under SANITIZE_MARKDOWN, keeping only text styling
 * inline and only the renderers' own classes.
 */
export function sanitizeUntrustedMarkdown(html: string): string {
  if (!markdownPurifier) {
    // Its own instance, so the HTML pages of document workspaces keep their layout styles.
    markdownPurifier = DOMPurify(typeof window === 'undefined' ? undefined : window);
    markdownPurifier.addHook('uponSanitizeAttribute', (node, data) => {
      if (data.attrName === 'style') data.attrValue = textOnlyStyle(data.attrValue);
      else if (data.attrName === 'class') data.attrValue = markdownClasses(data.attrValue);
      else {
        data.attrValue = followPrefixedIds(node, data.attrName, data.attrValue);
        return;
      }
      if (!data.attrValue) data.keepAttr = false;
    });
  }
  return markdownPurifier.sanitize(html, SANITIZE_MARKDOWN);
}
