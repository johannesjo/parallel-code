/**
 * Content at the size of the window: a diagram or an image. Plain DOM rather
 * than a component so markdown surfaces can open it from rendered HTML, and
 * with its own stylesheet so the phone UI, which lacks the desktop styles,
 * gets it too.
 */
import { createEffect, createRoot } from 'solid-js';
import { isTopmost, popDialog, pushDialog } from './dialog-stack';
import { createFocusTrap } from './focus-trap';
import './lightbox.css';

const LIGHTBOX_ID = 'lightbox';

const CLOSE_GLYPH =
  '<svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M3.72 3.72a.75.75 0 0 1 1.06 0L8 6.94l3.22-3.22a.749.749 0 0 1 1.275.326.749.749 0 0 1-.215.734L9.06 8l3.22 3.22a.749.749 0 0 1-.326 1.275.749.749 0 0 1-.734-.215L8 9.06l-3.22 3.22a.751.751 0 0 1-1.042-.018.751.751 0 0 1-.018-1.042L6.94 8 3.72 4.78a.75.75 0 0 1 0-1.06Z"/></svg>';

/** Shows `content` over the whole window until Esc, the close button or the backdrop. */
export function openLightbox(content: Element, label: string, returnFocusTo?: HTMLElement): void {
  if (document.getElementById(LIGHTBOX_ID)) return;
  const overlay = document.createElement('div');
  overlay.id = LIGHTBOX_ID;
  overlay.className = 'lightbox';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', label);

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'lightbox-close';
  close.setAttribute('aria-label', 'Close (Esc)');
  close.title = 'Close (Esc)';
  close.innerHTML = CLOSE_GLYPH; // nosemgrep: semgrep.no-inner-html-without-sanitize -- constant icon markup

  const body = document.createElement('div');
  body.className = 'lightbox-body';
  body.append(content);
  overlay.append(close, body);

  let stopWatching: (() => void) | undefined;
  function dismiss() {
    stopWatching?.();
    overlay.remove();
    window.removeEventListener('keydown', onKey, true);
    document.removeEventListener('click', onOutsideClick, true);
    popDialog(LIGHTBOX_ID);
    returnFocusTo?.focus();
  }
  // Outside it are the title bar and the app's notices. What a click opens there would be
  // behind it; putting a notice away opens nothing.
  function onOutsideClick(e: MouseEvent) {
    if (!(e.target instanceof Element) || overlay.contains(e.target)) return;
    if (e.target.closest('.app-notice') && !e.target.closest('.app-notice-body button')) return;
    dismiss();
  }
  // Capture phase, so the dialog underneath does not take the same Escape.
  function onKey(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !isTopmost(LIGHTBOX_ID)) return;
    e.stopPropagation();
    e.preventDefault();
    dismiss();
  }
  close.addEventListener('click', dismiss);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target === body) dismiss();
  });
  window.addEventListener('keydown', onKey, true);
  document.addEventListener('click', onOutsideClick, true);
  pushDialog(LIGHTBOX_ID, undefined, true);
  document.body.append(overlay);
  close.focus();
  createRoot((dispose) => {
    stopWatching = dispose;
    createFocusTrap(
      () => true,
      () => overlay,
    );
    // A dialog that its shortcut opens would lie behind it.
    createEffect(() => {
      if (!isTopmost(LIGHTBOX_ID)) dismiss();
    });
  });
}

/** Shows the image at `src` as large as the window allows, never upscaled. */
export function openImageLightbox(src: string, alt: string, returnFocusTo?: HTMLElement): void {
  const image = document.createElement('img');
  image.src = src;
  image.alt = alt;
  openLightbox(image, alt || 'Image', returnFocusTo);
}
