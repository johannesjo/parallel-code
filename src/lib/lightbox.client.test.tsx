import { afterEach, expect, it, vi } from 'vitest';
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
