import { createSignal } from 'solid-js';
import { render } from 'solid-js/web';
import { reconcile } from 'solid-js/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setStore } from '../store/core';
import { getPanelUserSize, setPanelUserSize } from '../store/ui';
import { ResizablePanel, type PanelChild } from './ResizablePanel';

vi.mock('../store/store', async () => import('../store/ui'));

let dispose: (() => void) | undefined;

beforeEach(() => setStore('panelUserSize', reconcile({})));
afterEach(() => {
  window.dispatchEvent(new MouseEvent('mouseup'));
  dispose?.();
  document.body.replaceChildren();
});

function mount(
  children: PanelChild[],
  absorberIds: string[],
  sizes: number[],
  direction: 'horizontal' | 'vertical' = 'vertical',
) {
  const [axis, setAxis] = createSignal(direction);
  const host = document.createElement('div');
  document.body.append(host);
  dispose = render(
    () => (
      <ResizablePanel
        direction={axis()}
        persistKey="test"
        absorberIds={absorberIds}
        children={children}
      />
    ),
    host,
  );
  const cells = [...host.querySelectorAll<HTMLElement>('.rp-cell')];
  cells.forEach((cell, index) => {
    // happy-dom has no layout engine; supply the browser's measured sizes.
    cell.getBoundingClientRect = () =>
      new DOMRect(0, 0, direction === 'horizontal' ? sizes[index] : 600, sizes[index]);
  });
  // Stand-in for the ResizeObserver tick that re-reads the layout in browsers.
  host.querySelectorAll('.resize-handle').forEach((h) => h.dispatchEvent(new Event('focus')));
  return {
    cells,
    setAxis,
    start(index: number) {
      host
        .querySelectorAll('.resize-handle')
        [
          index
        ].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 200, clientY: 200 }));
    },
    move(delta: number) {
      window.dispatchEvent(
        new MouseEvent('mousemove', { clientX: 200 + delta, clientY: 200 + delta }),
      );
    },
    release() {
      window.dispatchEvent(new MouseEvent('mouseup'));
    },
  };
}

const notes: PanelChild = {
  id: 'notes',
  minSize: 60,
  absorberWeight: 0.25,
  content: () => 'Notes',
};
const terminal: PanelChild = { id: 'terminal', minSize: 80, content: () => 'Terminal' };
const prompt: PanelChild = { id: 'prompt', minSize: 54, content: () => 'Prompt' };
const shell: PanelChild = { id: 'shell', minSize: 28, content: () => 'Shell' };

describe('ResizablePanel drag release', () => {
  it.each([0, 1])('keeps the split after dragging handle %i beside a collapsed shell', (handle) => {
    const sizes = [120, 28, 480];
    const panel = mount(
      [notes, { ...shell, noPin: () => true }, terminal],
      ['notes', 'terminal'],
      sizes,
    );
    panel.start(handle);
    panel.move(50);
    expect(panel.cells[0].style.flexBasis).toBe('170px');
    expect(panel.cells[2].style.flexBasis).toBe('430px');
    sizes[0] = 170;
    sizes[2] = 430;
    panel.release();

    expect(getPanelUserSize('test:notes')).toBe(170);
    expect(getPanelUserSize('test:terminal')).toBe(430);
    expect(getPanelUserSize('test:shell')).toBeUndefined();
    expect(
      Number(panel.cells[0].style.flexGrow) / Number(panel.cells[2].style.flexGrow),
    ).toBeCloseTo(170 / 430);
  });

  it('preserves both absorbers when resizing an expanded shell', () => {
    const sizes = [120, 160, 480];
    const panel = mount([notes, shell, terminal], ['notes', 'terminal'], sizes);
    panel.start(1);
    panel.move(60);
    expect(panel.cells[0].style.flexBasis).toBe('120px');
    sizes[1] = 220;
    sizes[2] = 420;
    panel.release();

    expect(getPanelUserSize('test:notes')).toBe(120);
    expect(getPanelUserSize('test:shell')).toBe(220);
    expect(getPanelUserSize('test:terminal')).toBe(420);
  });

  it.each([0, 1])(
    'clamps a drag past the minimum beside a collapsed shell at handle %i',
    (handle) => {
      const sizes = [120, 28, 480];
      const panel = mount(
        [notes, { ...shell, noPin: () => true }, terminal],
        ['notes', 'terminal'],
        sizes,
      );
      panel.start(handle);
      panel.move(-1000);
      expect(panel.cells[0].style.flexBasis).toBe('60px');
      expect(panel.cells[2].style.flexBasis).toBe('540px');
      sizes[0] = 60;
      sizes[2] = 540;
      panel.release();

      expect(getPanelUserSize('test:notes')).toBe(60);
      expect(getPanelUserSize('test:terminal')).toBe(540);
    },
  );

  it('uses the current sizes of every absorber after a previous saved split', () => {
    setPanelUserSize('test:notes', 100);
    setPanelUserSize('test:terminal', 300);
    const sizes = [200, 600, 100];
    const panel = mount([notes, terminal, prompt], ['notes', 'terminal'], sizes);
    panel.start(1);
    panel.move(-80);
    sizes[1] = 520;
    sizes[2] = 180;
    panel.release();

    expect(getPanelUserSize('test:notes')).toBe(200);
    expect(getPanelUserSize('test:terminal')).toBe(520);
    expect(getPanelUserSize('test:prompt')).toBe(180);
  });

  it('does not pin content or change proportions on a click without movement', () => {
    const panel = mount([notes, shell, terminal], ['notes', 'terminal'], [120, 160, 480]);
    panel.start(0);
    panel.release();

    expect(getPanelUserSize('test:notes')).toBeUndefined();
    expect(getPanelUserSize('test:shell')).toBeUndefined();
    expect(getPanelUserSize('test:terminal')).toBeUndefined();
  });

  it('keeps a sole absorber flexible and clamps its neighbor at the minimum', () => {
    const sizes = [160, 480];
    const panel = mount([shell, terminal], ['terminal'], sizes);
    panel.start(0);
    panel.move(1000);
    sizes[0] = 560;
    sizes[1] = 80;
    panel.release();

    expect(getPanelUserSize('test:shell')).toBe(560);
    expect(getPanelUserSize('test:terminal')).toBeUndefined();
    expect(panel.cells[1].style.flexGrow).toBe('1');
  });
});

describe('cascading past a minimum', () => {
  const files: PanelChild = { id: 'files', minSize: 100, content: () => 'Files' };
  const fixedNotes: PanelChild = { id: 'notes', minSize: 60, content: () => 'Notes' };

  it('takes space from the absorber below once the neighbor reaches its minimum', () => {
    const sizes = [150, 160, 400];
    const panel = mount([files, fixedNotes, shell], ['shell'], sizes);
    panel.start(0);
    panel.move(200);
    // Notes give up 100px to reach 60; the other 100px comes from the shell.
    expect(panel.cells[0].style.flexBasis).toBe('350px');
    expect(panel.cells[1].style.flexBasis).toBe('60px');
    panel.move(1000);
    // Stops once the shell is at its own 28px minimum: 150 + 100 + 372.
    expect(panel.cells[0].style.flexBasis).toBe('622px');
    panel.move(150);
    // Dragging back returns the space to the shell before the notes grow.
    expect(panel.cells[0].style.flexBasis).toBe('300px');
    expect(panel.cells[1].style.flexBasis).toBe('60px');
    panel.move(50);
    expect(panel.cells[1].style.flexBasis).toBe('110px');
    panel.release();

    expect(getPanelUserSize('test:files')).toBe(200);
    expect(getPanelUserSize('test:notes')).toBe(110);
    expect(getPanelUserSize('test:shell')).toBeUndefined();
  });

  it('shrinks the pane above once a shrinking pane reaches its minimum', () => {
    const sizes = [150, 160, 400];
    const panel = mount([files, fixedNotes, shell], ['shell'], sizes);
    panel.start(1);
    panel.move(-130);
    // Notes give up 100px to reach 60; files give up the other 30px.
    expect(panel.cells[0].style.flexBasis).toBe('120px');
    expect(panel.cells[1].style.flexBasis).toBe('60px');
    panel.move(-1000);
    // Stops once files are at their own 100px minimum.
    expect(panel.cells[0].style.flexBasis).toBe('100px');
    expect(panel.cells[2].style.flexBasis).toBe('550px');
    panel.move(-40);
    // Moving back down leaves files untouched while notes are above minimum.
    expect(panel.cells[0].style.flexBasis).toBe('auto');
    expect(panel.cells[1].style.flexBasis).toBe('120px');
    panel.move(-130);
    panel.release();

    expect(getPanelUserSize('test:files')).toBe(120);
    expect(getPanelUserSize('test:notes')).toBe(60);
    expect(getPanelUserSize('test:shell')).toBeUndefined();
  });

  it('does not cascade into an absorber above the handle', () => {
    const sizes = [400, 150, 160];
    const panel = mount([shell, files, fixedNotes], ['shell'], sizes);
    panel.start(1);
    panel.move(1000);
    expect(panel.cells[1].style.flexBasis).toBe('250px');
    expect(panel.cells[2].style.flexBasis).toBe('60px');
  });
});

describe('horizontal resizing', () => {
  it('resizes from the visible width when a saved side panel has shrunk to fit', () => {
    setPanelUserSize('test:shell', 700);
    const panel = mount([terminal, shell], ['terminal'], [360, 534], 'horizontal');
    expect(panel.cells[1].style.flexShrink).toBe('1');
    panel.start(0);
    panel.move(40);
    expect(panel.cells[1].style.flexBasis).toBe('494px');
    panel.release();
    expect(getPanelUserSize('test:shell')).toBe(494);
  });

  it('allows default widths to shrink and scrolls when minimum widths cannot fit', () => {
    const panel = mount(
      [terminal, { ...shell, defaultSize: 400 }],
      ['terminal'],
      [360, 320],
      'horizontal',
    );
    expect(panel.cells[1].style.flexShrink).toBe('1');
    expect(panel.cells[0].parentElement?.style.overflow).toBe('auto');
  });

  it.each(['blur', 'unmount', 'direction'])(
    'cancels a drag on %s without writing stale sizes',
    (reason) => {
      const panel = mount([terminal, shell], ['terminal'], [360, 400], 'horizontal');
      panel.start(0);
      panel.move(40);
      if (reason === 'blur') window.dispatchEvent(new Event('blur'));
      if (reason === 'unmount') dispose?.();
      if (reason === 'direction') panel.setAxis('vertical');
      panel.move(80);
      panel.release();
      expect(getPanelUserSize('test:shell')).toBeUndefined();
      expect(document.querySelector('.resize-handle.dragging')).toBeNull();
    },
  );
});

describe('keyboard resizing', () => {
  const press = (key: string, index = 0) => {
    const handle = document.querySelectorAll<HTMLElement>('.resize-handle')[index];
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    handle.dispatchEvent(event);
    return { handle, event };
  };
  const setHeight = (cell: HTMLElement, size: number) => {
    cell.getBoundingClientRect = () => new DOMRect(0, 0, 600, size);
  };

  it('moves a fixed side with arrow keys and stops at the neighbor minimum', () => {
    const panel = mount([terminal, shell], ['terminal'], [360, 534], 'horizontal');
    const { handle } = press('ArrowLeft');
    expect(handle.getAttribute('role')).toBe('separator');
    expect(getPanelUserSize('test:shell')).toBe(558);
    press('ArrowRight');
    expect(getPanelUserSize('test:shell')).toBe(510);
    // Leave only 10px above the terminal minimum, so the step is capped at +10.
    panel.cells[0].getBoundingClientRect = () => new DOMRect(0, 0, 90, 90);
    press('ArrowLeft');
    expect(getPanelUserSize('test:shell')).toBe(544);
  });

  it('exposes orientation, measured value, limits and the fixed child label', () => {
    mount(
      [terminal, { ...shell, resizeLabel: 'Resize shell' }],
      ['terminal'],
      [360, 534],
      'horizontal',
    );
    const handle = document.querySelector<HTMLElement>('.resize-handle');
    expect(handle?.getAttribute('aria-orientation')).toBe('vertical');
    expect(handle?.getAttribute('aria-label')).toBe('Resize shell');
    expect(handle?.getAttribute('aria-valuenow')).toBe('534');
    expect(handle?.getAttribute('aria-valuemin')).toBe('28');
    expect(handle?.getAttribute('aria-valuemax')).toBe('814');
    expect(handle?.getAttribute('tabindex')).toBe('0');
  });

  it('resizes vertically with ArrowUp and ArrowDown', () => {
    const panel = mount([terminal, shell], ['terminal'], [300, 200]);
    expect(document.querySelector('.resize-handle')?.getAttribute('aria-orientation')).toBe(
      'horizontal',
    );
    expect(press('ArrowUp').event.defaultPrevented).toBe(true);
    expect(getPanelUserSize('test:shell')).toBe(224);
    setHeight(panel.cells[1], 224);
    press('ArrowDown');
    expect(getPanelUserSize('test:shell')).toBe(200);
  });

  it('jumps to the minimum with Home and the maximum with End', () => {
    mount([terminal, shell], ['terminal'], [300, 200]);
    press('Home');
    expect(getPanelUserSize('test:shell')).toBe(28);
    press('End');
    // 200 + (300 - 80 terminal minimum)
    expect(getPanelUserSize('test:shell')).toBe(420);
  });

  it('resets the pin with Enter', () => {
    mount([terminal, shell], ['terminal'], [300, 200]);
    setPanelUserSize('test:shell', 250);
    press('Enter');
    expect(getPanelUserSize('test:shell')).toBeUndefined();
  });

  it('leaves other keys alone', () => {
    mount([terminal, shell], ['terminal'], [300, 200]);
    const { event } = press('a');
    expect(event.defaultPrevented).toBe(false);
    expect(getPanelUserSize('test:shell')).toBeUndefined();
  });

  it('does not shrink the fixed pane when the neighbor is already below its minimum', () => {
    mount([terminal, shell], ['terminal'], [50, 200]);
    const { handle, event } = press('ArrowUp');
    expect(event.defaultPrevented).toBe(true);
    expect(handle.getAttribute('aria-valuemax')).toBe('200');
    expect(getPanelUserSize('test:shell')).toBe(200);
    press('End');
    expect(getPanelUserSize('test:shell')).toBe(200);
  });

  it('is not focusable without a persistKey', () => {
    const host = document.createElement('div');
    document.body.append(host);
    dispose = render(
      () => <ResizablePanel direction="vertical" children={[terminal, shell]} />,
      host,
    );
    const handle = host.querySelector('.resize-handle');
    expect(handle?.hasAttribute('tabindex')).toBe(false);
    expect(handle?.hasAttribute('aria-valuenow')).toBe(false);
  });

  it('leaves a handle beside a noPin child out of the tab order', () => {
    mount([terminal, { ...shell, noPin: () => true }, prompt], ['prompt'], [300, 28, 60]);
    for (const handle of document.querySelectorAll('.resize-handle')) {
      expect(handle.hasAttribute('tabindex')).toBe(false);
    }
  });

  it('leaves handles between two absorbers drag-only', () => {
    mount([notes, terminal], ['notes', 'terminal'], [120, 480], 'horizontal');
    const { handle } = press('ArrowLeft');
    expect(handle.hasAttribute('tabindex')).toBe(false);
    expect(getPanelUserSize('test:notes')).toBeUndefined();
  });
});

describe('capped content-sized cells', () => {
  it('lays out the child as a flex column so it shrinks to the cap instead of being clipped', () => {
    const files: PanelChild = {
      id: 'files',
      minSize: 100,
      maxAutoSize: 'min(300px, 33vh)',
      content: () => 'Files',
    };
    const panel = mount([files, shell], ['shell'], [300, 400]);
    expect(panel.cells[0].style.maxHeight).toBe('min(300px, 33vh)');
    expect(panel.cells[0].style.display).toBe('flex');
    expect(panel.cells[0].style.flexDirection).toBe('column');
  });
});

describe('handles beside collapsed (noPin) sections', () => {
  // Stack-mode task with the notes/files zone collapsed on top: the zone and
  // the shell toolbar below it are both fixed, so a handle between them could
  // never follow the pointer — dragging it would only trade space between the
  // panes beyond the absorber.
  const collapsedZone: PanelChild = {
    id: 'notes-files',
    minSize: 32,
    noPin: () => true,
    content: () => 'Collapsed zone',
  };

  it('hides the handle after a leading noPin section whose sole absorber sits beyond it', () => {
    mount([collapsedZone, shell, terminal], ['terminal'], [32, 35, 500]);
    // Only the shell/terminal handle renders; the one under the collapsed
    // header is the dead grip.
    expect(document.querySelectorAll('.resize-handle')).toHaveLength(1);
  });

  it('hides the handle before a trailing noPin section whose sole absorber sits above it', () => {
    mount([terminal, shell, collapsedZone], ['terminal'], [500, 35, 32]);
    expect(document.querySelectorAll('.resize-handle')).toHaveLength(1);
  });

  it('keeps the handle when the sole absorber sits between the noPin side and it', () => {
    // The absorber above flexes around the fixed section, so the handle still
    // follows the pointer. It stays drag-only: its fixed side faces the noPin
    // child, so there is no keyboard target for it.
    mount([terminal, collapsedZone, shell], ['terminal'], [500, 32, 35]);
    expect(document.querySelectorAll('.resize-handle')).toHaveLength(1);
    expect(document.querySelector('.resize-handle')?.hasAttribute('tabindex')).toBe(false);
  });

  it('hides every handle when the sole absorber id matches no child', () => {
    // Split-right column with all three sections collapsed names a sentinel
    // absorber that is not a child, above a cards pane that never collapses.
    // Nothing can flex, so no grip can follow the pointer — including the one
    // between the cards pane and the collapsed section below it. findIndex
    // returns -1 for the sentinel; that must not stand in for an absorber
    // position on either side of a handle.
    const collapsed: PanelChild = { ...collapsedZone };
    mount(
      [
        { ...shell, id: 'cards' },
        { ...collapsed, id: 'changed-files' },
        { ...collapsed, id: 'notes' },
        { ...collapsed, id: 'shell-section' },
      ],
      ['none'],
      [120, 32, 32, 35],
    );
    expect(document.querySelectorAll('.resize-handle')).toHaveLength(0);
  });
});

describe('collapsed children preserve their pins (#204 review)', () => {
  it('keeps a collapsed child pin while collapsed and reapplies it on expand', () => {
    const [collapsed, setCollapsed] = createSignal(true);
    setPanelUserSize('test:shell', 300);
    const panel = mount(
      [notes, { ...shell, collapsed: () => collapsed() }, terminal],
      ['notes', 'terminal'],
      [120, 28, 480],
    );
    // The cleanup effect must not delete the pin just for being collapsed…
    expect(getPanelUserSize('test:shell')).toBe(300);
    // …and while collapsed the pin is ignored: the cell is content-sized.
    expect(panel.cells[1].style.height).not.toBe('300px');

    setCollapsed(false);

    expect(getPanelUserSize('test:shell')).toBe(300);
    expect(panel.cells[1].style.height).toBe('300px');
  });

  it('keeps a sibling pin while the sibling is only the temporary sole absorber', () => {
    // Split-right with the shells collapsed: absorberIds reroutes to the
    // changed-files pane, promoting it to sole absorber. Its pin is a
    // legitimate fixed size again the moment the shells expand, so the
    // cleanup must defer while any sibling is collapsed.
    const files: PanelChild = { id: 'files', minSize: 60, content: () => 'Files' };
    setPanelUserSize('test:files', 260);
    setPanelUserSize('test:shell', 300);
    mount([files, { ...shell, collapsed: () => true }], ['files'], [260, 35]);
    expect(getPanelUserSize('test:files')).toBe(260);
    expect(getPanelUserSize('test:shell')).toBe(300);
  });

  it('keeps an expanded absorber pin while a sibling absorber is collapsed', () => {
    // Multi-absorber panel: the collapsed sibling's pin is dormant, so the
    // one live pin is not an "asymmetric stale pixel value" to purge.
    const a: PanelChild = { id: 'a', minSize: 40, content: () => 'A' };
    const b: PanelChild = { id: 'b', minSize: 40, content: () => 'B' };
    setPanelUserSize('test:a', 100);
    mount([a, { ...b, collapsed: () => true }], ['a', 'b'], [100, 32]);
    expect(getPanelUserSize('test:a')).toBe(100);
  });

  it('keeps both pins across an absorber-role flip while one side is collapsed', () => {
    // Split ↔ stack style reroute: absorberIds narrows to the collapsed child,
    // then widens back on expand. Neither pin is stale at any step.
    const [absorbers, setAbsorbers] = createSignal(['a', 'b']);
    const [collapsed, setCollapsed] = createSignal(true);
    const a: PanelChild = { id: 'a', minSize: 40, content: () => 'A' };
    const b: PanelChild = { id: 'b', minSize: 40, content: () => 'B' };
    setPanelUserSize('test:a', 120);
    setPanelUserSize('test:b', 240);
    const host = document.createElement('div');
    document.body.append(host);
    dispose = render(
      () => (
        <ResizablePanel
          direction="vertical"
          persistKey="test"
          absorberIds={absorbers()}
          children={[a, { ...b, collapsed: () => collapsed() }]}
        />
      ),
      host,
    );

    setAbsorbers(['b']);
    expect(getPanelUserSize('test:b')).toBe(240);
    expect(getPanelUserSize('test:a')).toBe(120);

    setAbsorbers(['a', 'b']);
    setCollapsed(false);
    expect(getPanelUserSize('test:a')).toBe(120);
    expect(getPanelUserSize('test:b')).toBe(240);
  });

  it('still deletes a sole absorber pin when nothing is collapsed', () => {
    const files: PanelChild = { id: 'files', minSize: 60, content: () => 'Files' };
    setPanelUserSize('test:files', 260);
    mount([files, shell], ['files'], [260, 35]);
    expect(getPanelUserSize('test:files')).toBeUndefined();
  });
});

describe('default sizes', () => {
  it('uses a CSS length default verbatim so it can scale with the window', () => {
    // happy-dom rejects min()/vh values, so a percentage stands in for them.
    const panel = mount(
      [{ ...notes, absorberWeight: undefined, defaultSize: '40%' }, shell],
      ['shell'],
      [200, 400],
    );
    expect(panel.cells[0].style.flexBasis).toBe('40%');
    expect(panel.cells[0].style.height).toBe('40%');
    expect(panel.cells[0].style.flexShrink).toBe('0');
  });
});
