import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { createSignal } from 'solid-js';
import { IPC } from '../../electron/ipc/channels';
import type { SpBlockChoice } from '../../electron/shared/super-productivity-blocks';
import { store, setStore } from '../store/core';
import { refreshSpConnection } from '../store/superProductivity';
import { SpBlockField } from './SpBlockField';
import { SpGroupingSettings } from './SpGroupingSettings';

const { mockInvoke } = vi.hoisted(() => ({ mockInvoke: vi.fn() }));
vi.mock('../lib/ipc', () => ({ invoke: mockInvoke, Channel: vi.fn() }));

const TAGS = [
  { id: 'u', title: 'Ungeplant' },
  { id: 'b', title: 'Bugfix' },
  { id: 'h', title: 'Home' },
];
const BLOCK = {
  id: 'block',
  title: 'Sync is stable',
  isDone: false,
  projectId: 'sp-proj',
  parentId: null,
  tagIds: [],
  hasIssue: false,
};

let dispose: () => void = () => undefined;
let host: HTMLElement;

beforeEach(async () => {
  mockInvoke.mockImplementation(async (channel: string) => {
    if (channel === IPC.SuperProductivityGetState) return 'connected';
    if (channel === IPC.SuperProductivityListTags) return { ok: true, value: TAGS };
    if (channel === IPC.SuperProductivityListToday) return { ok: true, value: [BLOCK] };
    throw new Error(`unexpected channel ${channel}`);
  });
  setStore('superProductivityGrouping', 'off');
  setStore('superProductivityPickBlock', false);
  setStore('superProductivityUnplannedTag', undefined);
  setStore('superProductivityCategoryTags', []);
  setStore('projects', [
    { id: 'proj', name: 'Proj', path: '/r', color: 'red', superProductivityProjectId: 'sp-proj' },
  ]);
  await refreshSpConnection();
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  dispose();
  host.remove();
});

function choose(select: HTMLSelectElement | null, value: string) {
  if (!select) throw new Error('no select');
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

const optionTexts = () => [...host.querySelectorAll('option')].map((o) => o.textContent);

describe('SpGroupingSettings', () => {
  it('picks well-known tags on switching to blocks and leaves the model off', async () => {
    dispose = render(() => <SpGroupingSettings />, host);
    choose(host.querySelector('select'), 'block');
    await vi.waitFor(() => expect(store.superProductivityUnplannedTag?.id).toBe('u'));
    expect(store.superProductivityGrouping).toBe('block');
    expect(store.superProductivityCategoryTags).toEqual([{ id: 'b', title: 'Bugfix' }]);
    expect(store.superProductivityPickBlock).toBe(false);
    // The Unplanned tag is not offered as a category.
    const categories = [...host.querySelectorAll('fieldset label')].map((l) => l.textContent);
    expect(categories).toEqual(['Bugfix', 'Home']);
  });

  const button = () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Creat'));

  it('creates the missing suggested tags and picks them', async () => {
    setStore('superProductivityGrouping', 'block');
    const created: string[] = [];
    const base = mockInvoke.getMockImplementation();
    mockInvoke.mockImplementation(async (channel: string, args?: { title: string }) => {
      if (channel !== IPC.SuperProductivityCreateTag) return base?.(channel, args);
      const title = args?.title ?? '';
      created.push(title);
      return { ok: true, value: { id: `new-${title}`, title } };
    });
    dispose = render(() => <SpGroupingSettings />, host);
    await vi.waitFor(() => expect(button()).toBeDefined());
    button()?.click();
    await vi.waitFor(() => expect(button()).toBeUndefined());
    // Ungeplant and Bugfix exist, so they are used as they are.
    expect(created).toEqual([
      'Feature',
      'Maintenance',
      'Community',
      'Exploration',
      'Business',
      'Meeting',
    ]);
    expect(store.superProductivityUnplannedTag?.id).toBe('u');
    expect(store.superProductivityCategoryTags.map((t) => t.title)).toEqual(['Bugfix', ...created]);
  });

  it('says so when Super Productivity is too old to create tags', async () => {
    setStore('superProductivityGrouping', 'block');
    const base = mockInvoke.getMockImplementation();
    mockInvoke.mockImplementation(async (channel: string) =>
      channel === IPC.SuperProductivityCreateTag
        ? { ok: false, reason: 'unsupported' }
        : base?.(channel),
    );
    dispose = render(() => <SpGroupingSettings />, host);
    await vi.waitFor(() => expect(button()).toBeDefined());
    button()?.click();
    await vi.waitFor(() =>
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('Update it'),
    );
    expect(store.superProductivityCategoryTags).toEqual([]);
  });

  it('drops a category when it becomes the Unplanned tag', async () => {
    setStore('superProductivityGrouping', 'block');
    setStore('superProductivityCategoryTags', [TAGS[1], TAGS[2]]);
    dispose = render(() => <SpGroupingSettings />, host);
    await vi.waitFor(() => expect(host.querySelector('fieldset')).not.toBeNull());
    choose([...host.querySelectorAll('select')].at(-1) ?? null, 'h');
    expect(store.superProductivityUnplannedTag?.id).toBe('h');
    expect(store.superProductivityCategoryTags).toEqual([TAGS[1]]);
  });
});

describe('SpBlockField', () => {
  it('offers Automatic only while a model picks blocks', async () => {
    setStore('superProductivityGrouping', 'block');
    const [value, setValue] = createSignal<SpBlockChoice>('auto');
    const onChange = vi.fn(setValue);
    dispose = render(
      () => <SpBlockField projectId="proj" value={value()} onChange={onChange} />,
      host,
    );
    await vi.waitFor(() => expect(optionTexts()).toEqual(['Unplanned', 'Sync is stable']));
    setStore('superProductivityPickBlock', true);
    expect(optionTexts()).toEqual(['Automatic', 'Unplanned', 'Sync is stable']);
    choose(host.querySelector('select'), 'block');
    expect(onChange).toHaveBeenCalledWith('block');
  });

  it('keeps showing a preselected block once the list arrives', async () => {
    setStore('superProductivityGrouping', 'block');
    setStore('superProductivityPickBlock', true);
    dispose = render(
      () => <SpBlockField projectId="proj" value="block" onChange={vi.fn()} />,
      host,
    );
    expect(host.querySelector('select')?.value).toBe('block');
    await vi.waitFor(() => expect(optionTexts()).toContain('Sync is stable'));
    expect(host.querySelector('select')?.value).toBe('block');
  });
});
