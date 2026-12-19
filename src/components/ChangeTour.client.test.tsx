import { createRoot, createSignal, createEffect, Show } from 'solid-js';
import { render } from 'solid-js/web';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '../lib/ipc';
import { IPC } from '../../electron/ipc/channels';
import { parseUnifiedDiff } from '../lib/unified-diff-parser';
import { ChangeTour } from './ChangeTour';
import { ChangeTourButton } from './ChangeTourButton';
import { createChangeTour } from '../lib/create-change-tour';
import { diffFingerprint } from '../lib/diff-excerpt';
import { info as logInfo } from '../lib/log';
import { setAskCodeModel, setAskCodeProvider, store } from '../store/store';
import * as storeModule from '../store/store';
import { setStore as setCoreStore } from '../store/core';
import {
  CHANGE_TOUR_CODE_TIMEOUT_MS,
  CHANGE_TOUR_TIMEOUT_MS,
  CHANGE_TOUR_PROMPT_LIMIT,
} from '../../electron/shared/change-tour-limits';

const channels = vi.hoisted(
  () =>
    [] as {
      onmessage: ((message: { type: string; text?: string; exitCode?: number }) => void) | null;
      dispose: () => void;
    }[],
);
vi.mock('../lib/ipc', () => ({
  invoke: vi.fn(() => Promise.resolve()),
  Channel: class {
    onmessage = null;
    dispose = vi.fn();
    constructor() {
      channels.push(this);
    }
  },
}));
vi.mock('../store/store', async () => {
  const { createStore } = await import('solid-js/store');
  const [store, setStore] = createStore({
    askCodeProvider: 'minimax',
    askCodeModel: 'sonnet',
    agentEnvFiles: {},
    voiceToursEnabled: false,
    voiceSpeed: 1,
  });
  return {
    store,
    setAskCodeProvider: (provider: string) => setStore('askCodeProvider', provider),
    setAskCodeModel: (model: string) => setStore('askCodeModel', model),
    setVoiceToursEnabled: (enabled: boolean) => setStore('voiceToursEnabled', enabled),
  };
});
vi.mock('../lib/log', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/log')>()),
  info: vi.fn(),
}));
const disposers: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  disposers.splice(0).forEach((dispose) => dispose());
  document.body.replaceChildren();
  channels.length = 0;
  vi.clearAllMocks();
  vi.useRealTimers();
  setAskCodeProvider('minimax');
  setAskCodeModel('sonnet');
  setCoreStore('askCodeEffort', 'claude', undefined);
});
const diff = 'diff --git a/file.ts b/file.ts\n@@ -1 +1 @@\n-old\n+new\n';

function mount(initialDiff = diff, initiallyDisabled = false) {
  const [raw, setRaw] = createSignal(initialDiff);
  const [disabled, setDisabled] = createSignal(initiallyDisabled);
  const [readerOpen, setReaderOpen] = createSignal(false);
  const [outdated, setOutdated] = createSignal(false);
  const navigate = vi.fn();
  const host = document.createElement('div');
  document.body.append(host);
  disposers.push(
    render(() => {
      const tour = createChangeTour();
      createEffect(() => tour.reconcile(raw()));
      return (
        <>
          <ChangeTourButton
            tour={tour}
            disabled={disabled()}
            outdated={outdated()}
            onClick={() => {
              if (tour.stops().length) setReaderOpen(true);
              else
                tour.generate({
                  rawDiff: raw(),
                  files: parseUnifiedDiff(raw()),
                  taskName: 'Task',
                  worktreePath: '/repo',
                });
            }}
          />
          <Show when={readerOpen()}>
            <ChangeTour
              tour={tour}
              worktreePath="/repo"
              onNavigate={navigate}
              onFinish={() => setReaderOpen(false)}
            />
          </Show>
        </>
      );
    }, host),
  );
  return { host, setRaw, navigate, setReaderOpen, setDisabled, setOutdated };
}
function complete(index = 0, filePath = 'file.ts', questions?: string[]) {
  const stop = {
    title: 'Changed behavior',
    explanation: 'The returned value changes.',
    locations: [{ filePath, line: 1 }],
    questions,
  };
  channels[index].onmessage?.({
    type: 'chunk',
    text: JSON.stringify({ stops: [stop, { ...stop, title: 'Tests' }] }),
  });
  channels[index].onmessage?.({ type: 'done', exitCode: 0 });
}

function completeOverview(index: number) {
  channels[index].onmessage?.({
    type: 'chunk',
    text: JSON.stringify({
      gist: { title: 'Three files change together', explanation: 'Each file now returns b.' },
      verify: { title: 'Check the values', explanation: 'Confirm every caller expects b.' },
    }),
  });
  channels[index].onmessage?.({ type: 'done', exitCode: 0 });
}

const progressText = (host: HTMLElement) =>
  host.querySelector('.understanding-progress')?.textContent ?? '';
function buttonByText(host: HTMLElement, text: string): HTMLButtonElement {
  const button = [...host.querySelectorAll('button')].find(
    (candidate) => candidate.textContent === text || candidate.getAttribute('aria-label') === text,
  );
  if (!button) throw new Error(`No button ${text}`);
  return button;
}
async function flush() {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}
/** Generates the two-stop tour and opens the reader on its first stop. */
function openTour(questions?: string[]) {
  const mounted = mount();
  mounted.host.querySelector('button')?.click();
  complete(0, 'file.ts', questions);
  mounted.host.querySelector('button')?.click();
  return mounted;
}

const largeDiff = ['file.ts', 'second.ts', 'third.ts']
  .map(
    (filePath) =>
      `diff --git a/${filePath} b/${filePath}\n@@ -1 +1 @@\n-${'a'.repeat(CHANGE_TOUR_PROMPT_LIMIT / 3)}\n+${'b'.repeat(CHANGE_TOUR_PROMPT_LIMIT / 3)}\n`,
  )
  .join('');

describe('guided tour', () => {
  it('picks the tour model from the chevron beside Generate tour', () => {
    vi.useFakeTimers();
    const { host } = mount();
    const trigger = host.querySelector<HTMLButtonElement>('[aria-label="Tour model"]');
    const controls = host.querySelector('.change-tour-hover');
    if (!trigger || !controls) throw new Error('Missing model chevron');
    // The chevron is outside the hover anchor, so the help popover gives way to
    // the menu instead of standing over it.
    controls.dispatchEvent(new MouseEvent('mouseenter'));
    vi.advanceTimersByTime(500);
    vi.useRealTimers();
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
    trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    trigger.click();
    // No backend answers the Codex model list here, so that group stays empty.
    expect(document.querySelector('[role="menu"]')?.textContent).toContain('No Codex models found');
    const opus = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(
      (item) => item.textContent?.trim() === 'opus',
    );
    opus?.click();
    expect(store.askCodeProvider).toBe('claude');
    expect(store.askCodeModel).toBe('opus');
  });

  it('waits a moment before showing help to the pointer, so passing over it shows nothing', () => {
    vi.useFakeTimers();
    try {
      const { host } = mount();
      const controls = host.querySelector('.change-tour-hover');
      if (!controls) throw new Error('Missing generate control');
      const tooltip = () => document.querySelector('[role="tooltip"]');
      controls.dispatchEvent(new MouseEvent('mouseenter'));
      vi.advanceTimersByTime(400);
      expect(tooltip()).toBeNull();
      controls.dispatchEvent(new MouseEvent('mouseleave'));
      vi.advanceTimersByTime(1_000);
      expect(tooltip()).toBeNull();
      controls.dispatchEvent(new MouseEvent('mouseenter'));
      vi.advanceTimersByTime(500);
      expect(tooltip()).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('explains generation and the configured model on hover/focus without generating', () => {
    setAskCodeModel('MiniMax-M3.1-Flash');
    const { host } = mount();
    const button = host.querySelector('button');
    const controls = button?.closest('.change-tour-hover');
    if (!button || !controls) throw new Error('Missing generate control');
    expect(button.textContent).toBe('Generate tour');
    // The action and the model chevron beside it, and nothing else.
    expect(host.querySelectorAll('button')).toHaveLength(2);
    vi.useFakeTimers();
    controls.dispatchEvent(new MouseEvent('mouseenter'));
    vi.advanceTimersByTime(500);
    vi.useRealTimers();
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('MiniMax-M3.1-Flash');
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
      'Sends the selected tour diff',
    );
    expect(invoke).not.toHaveBeenCalled();
    setAskCodeModel('MiniMax-M2.7');
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('MiniMax-M2.7');
    setAskCodeProvider('claude');
    setAskCodeModel('sonnet');
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(
      'sonnet (CLI model alias)',
    );
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    button.focus();
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
    button.click();
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    expect(channels).toHaveLength(1);
  });

  it('dismisses focused button help on outside click without generating', () => {
    const { host } = mount();
    host.querySelector('button')?.focus();
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
    expect(invoke).not.toHaveBeenCalled();
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  });
  it('accepts commentary after streamed tour JSON without starting another request', () => {
    const { host } = mount();
    host.querySelector('button')?.click();
    const response = JSON.stringify({
      stops: [
        {
          title: 'Behavior',
          explanation: 'Changes the value.',
          locations: [{ filePath: 'file.ts', line: 1 }],
        },
      ],
    });
    channels[0].onmessage?.({ type: 'chunk', text: response });
    channels[0].onmessage?.({ type: 'chunk', text: '\nNote: tests were not executed.' });
    channels[0].onmessage?.({ type: 'done', exitCode: 0 });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('button')?.textContent).toContain('Start tour');
    expect(channels).toHaveLength(1);
  });
  it('logs request timing once without logging code or response content', () => {
    vi.useFakeTimers();
    const { host, setRaw } = mount();
    host.querySelector('button')?.click();
    vi.advanceTimersByTime(1200);
    channels[0].onmessage?.({ type: 'chunk', text: ' ' });
    vi.advanceTimersByTime(800);
    complete();
    setRaw(diff.replace('+new', '+newer'));
    expect(logInfo).toHaveBeenCalledExactlyOnceWith('changeTour', 'Tour request finished', {
      requestId: expect.any(String),
      provider: 'minimax',
      part: 1,
      parts: 1,
      promptChars: expect.any(Number),
      responseChars: expect.any(Number),
      firstOutputMs: 1200,
      durationMs: 2000,
      outcome: 'completed',
    });
  });
  it('hides the entire footer until changed files are available', () => {
    const { host, setDisabled } = mount(diff, true);
    expect(host.textContent).toBe('');
    expect(host.querySelector('button')).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
    setDisabled(false);
    expect(host.querySelector('button')?.textContent).toBe('Generate tour');
    setDisabled(true);
    expect(host.querySelector('button')).toBeNull();
  });

  it('keeps active and ready tours accessible if the live file list becomes empty', () => {
    const { host, setDisabled } = mount();
    host.querySelector('button')?.click();
    setDisabled(true);
    expect(host.querySelector('button[aria-busy="true"] .inline-spinner')).not.toBeNull();
    complete();
    expect(host.querySelector('button')?.textContent).toContain('Start tour');
    expect(host.querySelector('button')?.disabled).toBe(false);
  });

  it('shows a ready checkmark and opens the completed tour without regenerating it', () => {
    const { host, navigate } = mount();
    host.querySelector('button')?.click();
    expect(host.querySelector('[aria-label="Guided change tour"]')).toBeNull();
    complete();
    expect(host.querySelector('[aria-label="Tour ready"]')).not.toBeNull();
    expect(host.querySelector('button')?.textContent).toContain('Start tour');
    expect(navigate).not.toHaveBeenCalled();
    expect(host.querySelector('[aria-label="Guided change tour"]')).toBeNull();
    host.querySelector('button')?.click();
    expect(host.querySelector('[aria-label="Guided change tour"]')).not.toBeNull();
    expect(
      vi.mocked(invoke).mock.calls.filter(([channel]) => channel === IPC.AskAboutCode),
    ).toHaveLength(1);
  });
  it('shows a spinner, elapsed time and incoming response activity while generating', () => {
    vi.useFakeTimers();
    const { host } = mount();
    host.querySelector('button')?.click();
    expect(host.querySelector('.inline-spinner')).not.toBeNull();
    expect(host.querySelector('button')?.getAttribute('aria-busy')).toBe('true');
    vi.advanceTimersByTime(5000);
    expect(host.textContent).toContain('Waiting for provider · 5s');
    channels[0].onmessage?.({ type: 'chunk', text: '{' });
    expect(host.textContent).toContain('Receiving response · 5s');
    channels[0].onmessage?.({ type: 'error', text: 'Provider disconnected' });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Provider disconnected');
  });

  it('times out when IPC never completes and ignores late results', () => {
    vi.useFakeTimers();
    vi.mocked(invoke).mockImplementationOnce(() => new Promise(() => {}));
    const { host, navigate } = mount(largeDiff);
    host.querySelector('button')?.click();
    vi.advanceTimersByTime(CHANGE_TOUR_TIMEOUT_MS + 5000);
    expect(logInfo).toHaveBeenCalledWith(
      'changeTour',
      'Tour request finished',
      expect.objectContaining({
        outcome: 'timeout',
        firstOutputMs: null,
        durationMs: CHANGE_TOUR_TIMEOUT_MS + 5000,
      }),
    );
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      'did not finish within five minutes',
    );
    expect(host.querySelector('.inline-spinner')).toBeNull();
    expect(host.querySelector('button')?.getAttribute('aria-busy')).toBe('false');
    expect(invoke).toHaveBeenCalledWith(
      IPC.CancelAskAboutCode,
      expect.objectContaining({ requestId: expect.any(String) }),
    );
    complete();
    expect(navigate).not.toHaveBeenCalled();
    expect(channels).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cleans up each part’s timers and cancels them when the diff changes', () => {
    vi.useFakeTimers();
    const { host, setRaw } = mount(largeDiff);
    host.querySelector('button')?.click();
    expect(vi.getTimerCount()).toBe(2);
    complete();
    expect(channels).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(2);
    setRaw(diff);
    expect(vi.getTimerCount()).toBe(0);
    expect(host.querySelector('.inline-spinner')).toBeNull();
  });

  it('generates on request and navigates stops', () => {
    const { host, navigate } = mount();
    expect(invoke).not.toHaveBeenCalled();
    host.querySelector('button')?.click();
    expect(invoke).toHaveBeenCalledWith(
      IPC.AskAboutCode,
      expect.objectContaining({ provider: 'minimax', purpose: 'tour' }),
    );
    complete();
    host.querySelector('button')?.click();
    expect(progressText(host)).toContain('1 / 2');
    expect(navigate).toHaveBeenCalledWith({ filePath: 'file.ts', line: 1 });
    const content = host.querySelector<HTMLElement>('.change-tour-stage');
    if (!content) throw new Error('Tour content is missing');
    content.scrollTop = 120;
    buttonByText(host, 'Next').click();
    expect(progressText(host)).toContain('2 / 2');
    expect(host.querySelector('h2')?.textContent).toBe('Tests');
    expect(content.scrollTop).toBe(0);
  });

  it('runs at the reasoning level picked for tours', () => {
    setAskCodeProvider('claude');
    setCoreStore('askCodeEffort', 'claude', 'max');
    const { host } = mount();
    host.querySelector('button')?.click();
    expect(invoke).toHaveBeenCalledWith(
      IPC.AskAboutCode,
      expect.objectContaining({ provider: 'claude', effort: 'max' }),
    );
  });

  it('cancels and ignores a stale response when the diff changes', () => {
    const { host, setRaw, navigate } = mount();
    host.querySelector('button')?.click();
    setRaw(diff.replace('+new', '+newer'));
    expect(invoke).toHaveBeenCalledWith(
      IPC.CancelAskAboutCode,
      expect.objectContaining({ requestId: expect.any(String) }),
    );
    complete();
    expect(navigate).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain('Changed behavior');
  });

  it('shows provider failures without treating a partial explanation as a tour', () => {
    const { host } = mount();
    host.querySelector('button')?.click();
    channels[0].onmessage?.({ type: 'error', text: 'Provider unavailable' });
    channels[0].onmessage?.({ type: 'done', exitCode: 1 });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Provider unavailable');
  });

  // The Claude CLI prints API errors and usage limits to stdout in text mode.
  it('shows what the provider printed when it fails without stderr', () => {
    const { host } = mount();
    host.querySelector('button')?.click();
    channels[0].onmessage?.({ type: 'chunk', text: 'Invalid API key\n' });
    channels[0].onmessage?.({ type: 'done', exitCode: 1 });
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Invalid API key');
  });

  it('processes a large diff sequentially and combines all parts into one tour', () => {
    const { host, navigate } = mount(largeDiff);
    host.querySelector('button')?.click();
    expect(host.querySelector('button')?.textContent).toContain('part 1 of 3');
    expect(channels).toHaveLength(1);
    complete();
    expect(channels).toHaveLength(2);
    expect(host.querySelector('button')?.textContent).toContain('part 2 of 3');
    expect(navigate).not.toHaveBeenCalled();
    complete(1, 'second.ts');
    complete(2, 'third.ts');
    // Each part saw only its own files, so a last request writes the opening card.
    expect(channels).toHaveLength(4);
    expect(host.querySelector('button')?.textContent).toContain('Writing the overview');
    expect(navigate).not.toHaveBeenCalled();
    completeOverview(3);
    host.querySelector('button')?.click();
    // The gist, the six stops of the three parts, then the closing card.
    expect(progressText(host)).toContain('1 / 8');
    expect(host.textContent).toContain('Three files change together');
    expect(host.querySelector('[role="status"]')).toBeNull();
    const prompts = vi
      .mocked(invoke)
      .mock.calls.filter(([channel]) => channel === IPC.AskAboutCode)
      .map(([, args]) => args?.prompt as string);
    for (const prompt of prompts)
      expect(prompt.length).toBeLessThanOrEqual(CHANGE_TOUR_PROMPT_LIMIT);
    expect(prompts[3]).toContain('third.ts');
    expect(prompts[3]).not.toContain('aaaa');
  });

  it('shows the stops of a large diff alone when its overview fails', () => {
    const { host, navigate } = mount(largeDiff);
    host.querySelector('button')?.click();
    complete();
    complete(1, 'second.ts');
    complete(2, 'third.ts');
    channels[3].onmessage?.({ type: 'chunk', text: 'not json' });
    channels[3].onmessage?.({ type: 'done', exitCode: 0 });
    host.querySelector('button')?.click();
    expect(progressText(host)).toContain('1 / 6');
    expect(host.textContent).toContain('STOP 1');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(navigate).toHaveBeenCalledWith({ filePath: 'file.ts', line: 1 });
  });

  it('cancels the active part and never starts remaining parts', () => {
    const { host, navigate } = mount(largeDiff);
    host.querySelector('button')?.click();
    complete();
    // The action shows the run; only the × beside it stops it.
    host.querySelector<HTMLButtonElement>('.change-tour-action')?.click();
    expect(invoke).not.toHaveBeenCalledWith(IPC.CancelAskAboutCode, expect.anything());
    host.querySelector<HTMLButtonElement>('button[aria-label="Cancel tour generation"]')?.click();
    // The × goes away with the run; focus stays on the tour instead of falling to the page.
    expect(document.activeElement).toBe(host.querySelector('.change-tour-action'));
    // Focus moved there by the ×, not by the user: no help pops up over the dialog.
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    complete(1, 'second.ts');
    expect(channels).toHaveLength(2);
    expect(navigate).not.toHaveBeenCalled();
    const calls = vi.mocked(invoke).mock.calls;
    const activeRequest = calls.filter(([channel]) => channel === IPC.AskAboutCode)[1][1];
    expect(invoke).toHaveBeenCalledWith(IPC.CancelAskAboutCode, {
      requestId: activeRequest?.requestId,
    });
  });

  it('does not present a partial tour as complete if a later part fails', () => {
    const { host, navigate } = mount(largeDiff);
    host.querySelector('button')?.click();
    complete();
    channels[1].onmessage?.({ type: 'error', text: 'Provider unavailable' });
    channels[1].onmessage?.({ type: 'done', exitCode: 1 });
    expect(channels).toHaveLength(2);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Provider unavailable');
    expect(host.textContent).not.toContain('Stop 1');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('draws each stop as a tour card with its label and tone', () => {
    const { host } = mount();
    host.querySelector('button')?.click();
    const stop = {
      label: 'entry point',
      title: 'Risky change',
      explanation: 'Callers break.',
      tone: 'risk',
      whyItMatters: 'Existing data is rewritten.',
      locations: [{ filePath: 'file.ts', line: 1 }],
    };
    channels[0].onmessage?.({ type: 'chunk', text: JSON.stringify({ stops: [stop] }) });
    channels[0].onmessage?.({ type: 'done', exitCode: 0 });
    host.querySelector('button')?.click();
    const card = host.querySelector('.understanding-card');
    expect(card?.getAttribute('data-tone')).toBe('risk');
    expect(card?.textContent).toContain('⚠ ENTRY POINT');
    expect(card?.textContent).toContain('Existing data is rewritten.');
    expect(card?.querySelector('.understanding-ref')?.textContent).toBe('file.ts:1');
  });

  it('jumps stops from the progress strip and with arrow keys while the tour has focus', () => {
    const { host, navigate } = openTour();
    buttonByText(host, 'Card 2 of 2: Tests').click();
    expect(progressText(host)).toContain('2 / 2');
    const previous = buttonByText(host, 'Previous');
    previous.focus();
    previous.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(progressText(host)).toContain('1 / 2');
    // Outside the tour the keys belong to the diff.
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(progressText(host)).toContain('1 / 2');
    expect(navigate).toHaveBeenLastCalledWith({ filePath: 'file.ts', line: 1 });
  });

  it('opens with the gist, closes with what to verify and highlights a stop range', () => {
    const { host, navigate } = mount();
    host.querySelector('button')?.click();
    const stop = {
      title: 'Returns the new value',
      explanation: 'The returned value changes.',
      locations: [{ filePath: 'file.ts', line: 1, endLine: 2 }],
    };
    channels[0].onmessage?.({
      type: 'chunk',
      text: JSON.stringify({
        gist: { title: 'The file now returns new', explanation: 'It returned old.' },
        stops: [stop],
        verify: { title: 'Check callers expect new', explanation: 'Callers compare it.' },
      }),
    });
    channels[0].onmessage?.({ type: 'done', exitCode: 0 });
    host.querySelector('button')?.click();
    expect(progressText(host)).toContain('1 / 3');
    expect(host.querySelector('.understanding-card')?.textContent).toContain('THE GIST');
    // The gist is about the whole change, so it points nowhere in the diff.
    expect(navigate).not.toHaveBeenCalled();
    buttonByText(host, 'Next').click();
    expect(navigate).toHaveBeenLastCalledWith({ filePath: 'file.ts', line: 1, endLine: 2 });
    expect(host.querySelector('.understanding-ref')?.textContent).toBe('file.ts:1-2');
    buttonByText(host, 'Next').click();
    expect(host.querySelector('.understanding-card')?.textContent).toContain('BEFORE MERGING');
  });

  it('lists every card title in the overview and opens the one picked', () => {
    const { host } = openTour();
    buttonByText(host, 'Show overview').click();
    const items = [...host.querySelectorAll('.understanding-overview li')];
    expect(items.map((item) => item.textContent)).toEqual([
      'STOP 1Changed behavior',
      'STOP 2Tests',
    ]);
    expect(host.querySelector('.understanding-overview [aria-current="step"]')?.textContent).toBe(
      'STOP 1Changed behavior',
    );
    items[1].querySelector('button')?.click();
    expect(host.querySelector('.understanding-overview')).toBeNull();
    expect(progressText(host)).toContain('2 / 2');
  });

  it('marks a ready tour of older code as out of date', () => {
    const { host, setOutdated } = mount();
    host.querySelector('button')?.click();
    complete();
    setOutdated(true);
    expect(host.querySelector('button')?.textContent).toContain('Start tour · out of date');
  });

  it('drops the stop count from a resumed tour of older code', () => {
    const { host, setReaderOpen, setOutdated } = openTour();
    buttonByText(host, 'Next').click();
    setReaderOpen(false);
    setOutdated(true);
    expect(host.querySelector('button')?.textContent).toContain('Resume tour · out of date');
    expect(host.querySelector('button')?.textContent).not.toContain('2/2');
  });

  it('records the diff a whole-task tour explains, but not a single commit’s', async () => {
    vi.mocked(invoke).mockResolvedValue(diff);
    await createRoot(async (dispose) => {
      const tour = createChangeTour();
      await tour.generateForTask({ worktreePath: '/repo', taskName: 'Task' });
      expect(tour.basis()?.fingerprint).toBe(diffFingerprint(diff));
      await tour.generateForTask({ worktreePath: '/repo', taskName: 'Task', selectedCommit: 'c1' });
      expect(tour.basis()).toBeUndefined();
      dispose();
    });
  });

  it('gives the tour the request, the plan and the messages of the commits it covers', async () => {
    vi.mocked(invoke).mockImplementation((async (channel: string) =>
      channel === IPC.GetBranchCommits
        ? [
            { hash: 'aaa111', message: 'feat: add retry', body: 'Uploads failed on 429.' },
            { hash: 'bbb222', message: 'test: cover retry', body: '' },
          ]
        : diff) as typeof invoke);
    const prompt = () =>
      String(
        vi
          .mocked(invoke)
          .mock.calls.filter(([channel]) => channel === IPC.AskAboutCode)
          .at(-1)?.[1]?.prompt,
      );
    await createRoot(async (dispose) => {
      const tour = createChangeTour();
      const task = {
        worktreePath: '/repo',
        baseBranch: 'main',
        taskName: 'Task',
        request: 'Retry failed uploads',
        plan: '1. Add a retry loop',
      };
      await tour.generateForTask(task);
      expect(invoke).toHaveBeenCalledWith(IPC.GetBranchCommits, {
        worktreePath: '/repo',
        baseBranch: 'main',
        withBody: true,
      });
      expect(prompt()).toContain(
        JSON.stringify({
          request: 'Retry failed uploads',
          plan: '1. Add a retry loop',
          commits: 'feat: add retry\n\nUploads failed on 429.\n\ntest: cover retry',
        }),
      );
      // A single commit's tour gets that commit's message only.
      await tour.generateForTask({ ...task, selectedCommit: 'bbb222' });
      expect(prompt()).toContain('"commits":"test: cover retry"');
      // Uncommitted work has no message, so no commits are read.
      vi.mocked(invoke).mockClear();
      await tour.generateForTask({ ...task, selectedCommit: 'uncommitted' });
      expect(invoke).not.toHaveBeenCalledWith(IPC.GetBranchCommits, expect.anything());
      expect(prompt()).toContain('{"request":"Retry failed uploads","plan":"1. Add a retry loop"}');
      dispose();
    });
  });

  it('still tours the diff when the commit messages cannot be read', async () => {
    vi.mocked(invoke).mockImplementation((async (channel: string) => {
      if (channel === IPC.GetBranchCommits) throw new Error('git failed');
      return diff;
    }) as typeof invoke);
    await createRoot(async (dispose) => {
      const tour = createChangeTour();
      await tour.generateForTask({ worktreePath: '/repo', taskName: 'Task', request: 'Fix it' });
      expect(invoke).toHaveBeenCalledWith(
        IPC.AskAboutCode,
        expect.objectContaining({ prompt: expect.stringContaining('{"request":"Fix it"}') }),
      );
      expect(tour.error()).toBe('');
      dispose();
    });
  });

  it('lets Claude read the code around the diff, with the longer deadline', () => {
    vi.useFakeTimers();
    setAskCodeProvider('claude');
    const { host } = mount();
    host.querySelector('button')?.click();
    expect(invoke).toHaveBeenCalledWith(
      IPC.AskAboutCode,
      expect.objectContaining({
        purpose: 'tour-code',
        prompt: expect.stringContaining('read the repository with read-only tools'),
      }),
    );
    vi.advanceTimersByTime(CHANGE_TOUR_TIMEOUT_MS + 5000);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    vi.advanceTimersByTime(CHANGE_TOUR_CODE_TIMEOUT_MS - CHANGE_TOUR_TIMEOUT_MS);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      'did not finish within ten minutes',
    );
  });

  it('keeps Codex on the diff in a Docker task, which it does not read', async () => {
    setAskCodeProvider('codex');
    vi.mocked(invoke).mockResolvedValue(diff);
    const lastAsk = () =>
      vi
        .mocked(invoke)
        .mock.calls.filter(([channel]) => channel === IPC.AskAboutCode)
        .at(-1)?.[1];
    await createRoot(async (dispose) => {
      const tour = createChangeTour();
      await tour.generateForTask({ worktreePath: '/repo', taskName: 'Task' });
      expect(lastAsk()).toMatchObject({ provider: 'codex', purpose: 'tour-code' });
      await tour.generateForTask({ worktreePath: '/repo', taskName: 'Task', dockerMode: true });
      expect(invoke).toHaveBeenCalledWith(
        IPC.AskAboutCode,
        expect.objectContaining({ provider: 'codex', purpose: 'tour' }),
      );
      tour.retry();
      expect(lastAsk()).toMatchObject({ purpose: 'tour' });
      dispose();
    });
  });

  it('offers to resume a tour the reader left midway', () => {
    const { host, setReaderOpen } = openTour();
    buttonByText(host, 'Next').click();
    setReaderOpen(false);
    expect(host.querySelector('button')?.textContent).toContain('Resume tour · 2/2');
  });

  it('asks about a stop with the diff as context and keeps the answer under it', async () => {
    const { host } = openTour();
    const input = host.querySelector<HTMLInputElement>('.understanding-ask-input');
    if (!input) throw new Error('Ask input is missing');
    input.value = 'Why this value?';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(host.querySelector('.understanding-thread[aria-busy="true"]')?.textContent).toContain(
      'Why this value?',
    );
    const asks = vi.mocked(invoke).mock.calls.filter(([channel]) => channel === IPC.AskAboutCode);
    expect(asks[1][1]?.purpose).toBe('understand');
    const prompt = String(asks[1][1]?.prompt);
    expect(prompt).toContain('the code change');
    expect(prompt).toContain('the diff the tour was built from');
    expect(prompt).toContain('+new');
    const answer = {
      cards: [{ label: 'ANSWER', title: 'Because', body: 'Reasons.', tone: 'neutral' }],
    };
    channels[1].onmessage?.({ type: 'chunk', text: JSON.stringify(answer) });
    channels[1].onmessage?.({ type: 'done', exitCode: 0 });
    await flush();
    expect(host.querySelector('.understanding-thread')?.textContent).toContain('Because');
    expect(
      host.querySelector('.understanding-segments > button')?.hasAttribute('data-answered'),
    ).toBe(true);
    // The answer stays with its stop.
    buttonByText(host, 'Next').click();
    expect(host.querySelector('.understanding-thread')).toBeNull();
  });

  it('lets readers retry a cancelled suggestion and hides it after an answer', async () => {
    const question = 'Which callers depend on the old return value?';
    const { host } = openTour([question]);
    const suggestion = () => host.querySelector<HTMLButtonElement>('.tour-question');
    expect(suggestion()?.textContent).toContain(question);
    suggestion()?.click();
    await flush();
    expect(suggestion()?.disabled).toBe(true);
    buttonByText(host, 'Cancel question').click();
    expect(suggestion()?.disabled).toBe(false);
    suggestion()?.click();
    await flush();
    const asks = vi.mocked(invoke).mock.calls.filter(([channel]) => channel === IPC.AskAboutCode);
    expect(asks).toHaveLength(3);
    expect(String(asks[2][1]?.prompt)).toContain(JSON.stringify(question));
    channels[2].onmessage?.({
      type: 'chunk',
      text: JSON.stringify({
        cards: [{ label: 'ANSWER', title: 'Callers', body: 'Check callers.' }],
      }),
    });
    channels[2].onmessage?.({ type: 'done', exitCode: 0 });
    await flush();
    expect(suggestion()).toBeNull();
    expect(host.querySelector('.understanding-thread')?.getAttribute('aria-label')).toBe(question);
    buttonByText(host, 'Next').click();
    expect(suggestion()?.disabled).toBe(false);
    expect(host.querySelector('.understanding-thread')).toBeNull();
  });

  it('reworks the tour from the same diff with the reader request', () => {
    const { host } = openTour();
    buttonByText(host, 'Rework tour').click();
    const input = host.querySelector<HTMLInputElement>('.tour-rework input');
    if (!input) throw new Error('Rework input is missing');
    input.value = 'Tests first';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(host.querySelector('.change-tour')?.textContent).toContain('Reworking tour…');
    const asks = vi.mocked(invoke).mock.calls.filter(([channel]) => channel === IPC.AskAboutCode);
    expect(String(asks[1][1]?.prompt)).toContain('"Tests first"');
    expect(String(asks[1][1]?.prompt)).toContain('+new');
    complete(1);
    expect(progressText(host)).toContain('1 / 2');
  });
});

describe('narration', () => {
  // Added by the store mock above; the real store sets the flag through Settings.
  const setVoiceToursEnabled = (
    storeModule as unknown as { setVoiceToursEnabled: (on: boolean) => void }
  ).setVoiceToursEnabled;
  const spoken = () =>
    vi
      .mocked(invoke)
      .mock.calls.filter(([channel]) => channel === IPC.VoiceSpeak)
      .map(([, args]) => (args as { text: string }).text);
  function voiceReady() {
    vi.mocked(invoke).mockImplementation(((channel: string) =>
      Promise.resolve(
        {
          [IPC.VoiceStatus]: { state: 'ready', downloadedBytes: 0, totalBytes: 115_000_000 },
          [IPC.VoiceSpeak]: { samples: new Float32Array(), sampleRate: 22_050 },
        }[channel],
      )) as typeof invoke);
    disposers.push(() => {
      setVoiceToursEnabled(false);
      vi.mocked(invoke).mockImplementation((() => Promise.resolve()) as typeof invoke);
    });
  }

  it('offers no Play and asks for no spoken script while voice tours are off', async () => {
    const { host } = openTour();
    await flush();
    expect(() => buttonByText(host, 'Play narration')).toThrow();
    const asks = vi.mocked(invoke).mock.calls.filter(([channel]) => channel === IPC.AskAboutCode);
    expect(String(asks[0][1]?.prompt)).not.toContain('"say"');
  });

  it('asks for a spoken script, reads each stop aloud and moves on to the next', async () => {
    setVoiceToursEnabled(true);
    voiceReady();
    const { host } = openTour();
    await flush();
    const asks = vi.mocked(invoke).mock.calls.filter(([channel]) => channel === IPC.AskAboutCode);
    expect(String(asks[0][1]?.prompt)).toContain('"say"');

    buttonByText(host, 'Play narration').click();
    await vi.waitFor(() =>
      expect(spoken()).toEqual(['Changed behavior.', 'The returned value changes.']),
    );
    expect(buttonByText(host, 'Pause narration')).toBeTruthy();
    await vi.waitFor(() => expect(progressText(host)).toContain('2 / 2'), { timeout: 3_000 });
    await vi.waitFor(() => expect(spoken()).toContain('Tests.'));
  });

  it('plays and pauses with P while the tour has focus', async () => {
    setVoiceToursEnabled(true);
    voiceReady();
    const { host } = openTour();
    await flush();
    const press = () =>
      buttonByText(host, 'Next').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'p', bubbles: true }),
      );
    press();
    await vi.waitFor(() => expect(buttonByText(host, 'Pause narration')).toBeTruthy());
    press();
    expect(buttonByText(host, 'Play narration')).toBeTruthy();
  });

  it('offers the one-time download when the voice is missing', async () => {
    setVoiceToursEnabled(true);
    voiceReady();
    vi.mocked(invoke).mockImplementation(((channel: string) =>
      Promise.resolve(
        channel === IPC.VoiceStatus
          ? { state: 'missing', downloadedBytes: 0, totalBytes: 114_000_000 }
          : undefined,
      )) as typeof invoke);
    const { host } = openTour();
    await flush();
    buttonByText(host, 'Play narration').click();
    await vi.waitFor(() =>
      expect(host.textContent).toContain('Voice needs a one-time download (114 MB).'),
    );
    expect(spoken()).toEqual([]);
  });
});
