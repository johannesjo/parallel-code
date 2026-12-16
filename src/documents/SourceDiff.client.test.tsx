import { render } from 'solid-js/web';
import { afterEach, expect, it } from 'vitest';
import { SourceDiff } from './SourceDiff';

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  document.body.replaceChildren();
});

it('heads each change with the line it starts on, in words rather than diff syntax', () => {
  // A hunk opens with unchanged context; the heading names the first changed line.
  const raw = [
    'diff --git a/brief.md b/brief.md',
    '--- a/brief.md',
    '+++ b/brief.md',
    '@@ -3,2 +3,2 @@',
    ' Intro',
    '-Old aim',
    '+New aim',
    '@@ -40,1 +40,1 @@',
    '-Old close',
    '+New close',
    '',
  ].join('\n');
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(() => <SourceDiff raw={raw} />, host);

  const heads = [...host.querySelectorAll('.docws-diff-hunk')].map((el) => el.textContent);
  expect(heads).toEqual(['Line 4', 'Line 40']);
  expect(host.textContent).not.toContain('@@');
  expect(host.textContent).toContain('+New aim');
});
