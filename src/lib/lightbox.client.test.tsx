import { afterEach, expect, it, vi } from 'vitest';
import { popDialog, pushDialog } from './dialog-stack';
import { openImageLightbox } from './lightbox';

const lightbox = () => document.getElementById('lightbox');

afterEach(() => {
  lightbox()?.querySelector('button')?.click();
  document.body.replaceChildren();
});

it('makes way for what a click on the title bar opens', () => {
  const settings = document.createElement('button');
  const openSettings = vi.fn();
  settings.addEventListener('click', openSettings);
  document.body.append(settings);

  openImageLightbox('data:,', 'Chart');
  lightbox()?.querySelector('img')?.click();
  expect(lightbox()).not.toBeNull();

  settings.click();
  expect(openSettings).toHaveBeenCalledOnce();
  expect(lightbox()).toBeNull();
});

it('makes way for a dialog that opens over it', () => {
  openImageLightbox('data:,', 'Chart');
  pushDialog('shortcuts');
  expect(lightbox()).toBeNull();
  popDialog('shortcuts');

  // And can open again.
  openImageLightbox('data:,', 'Chart');
  expect(lightbox()).not.toBeNull();
});

it('keeps Tab inside, away from what it covers', () => {
  const behind = document.body.appendChild(document.createElement('button'));
  openImageLightbox('data:,', 'Chart', behind);
  const close = lightbox()?.querySelector('button');
  expect(document.activeElement).toBe(close);
  const press = () => {
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
    document.activeElement?.dispatchEvent(tab);
    return tab.defaultPrevented;
  };
  expect(press()).toBe(true);
  expect(document.activeElement).toBe(close);

  close?.click();
  expect(document.activeElement).toBe(behind);
  expect(press()).toBe(false);
});
