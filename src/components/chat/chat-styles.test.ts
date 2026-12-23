import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(resolve(__dirname, 'chat.css'), 'utf8');

describe('the host’s cards inside the chat', () => {
  // They bring their own look; one of these rules reaching them would restyle their buttons.
  it('are left out of the chat’s rules for every button and summary', () => {
    const everyControl = css.match(/^\.chat-ui (?:button|summary)\b[^,{]*/gm) ?? [];

    expect(everyControl.length).toBeGreaterThan(0);
    expect(everyControl.filter((rule) => !rule.includes(':where(:not(.chat-cards *))'))).toEqual(
      [],
    );
  });
});
