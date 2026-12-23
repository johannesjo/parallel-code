import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'solid-js/web';
import { PairedPhonesList } from './PairedPhonesList';
import type { PairedPhone } from '../store/types';

let dispose: (() => void) | undefined;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});
afterEach(() => {
  dispose?.();
  host.remove();
});

const phones: PairedPhone[] = [
  {
    id: 'a',
    name: 'iPhone · Safari',
    pairedAt: Date.UTC(2026, 11, 3, 12),
    remembered: true,
    connected: true,
  },
  { id: 'b', name: null, pairedAt: null, remembered: true, connected: false },
  {
    id: 'c',
    name: 'Pixel 8 · Chrome',
    pairedAt: Date.UTC(2026, 11, 20, 12),
    remembered: false,
    connected: false,
  },
];

function mount(onRevoke: (id: string) => Promise<void>) {
  dispose = render(() => <PairedPhonesList phones={phones} onRevoke={onRevoke} />, host);
}

describe('PairedPhonesList', () => {
  it('lists each phone with its name, pairing date and connection', () => {
    mount(async () => {});
    const rows = [...host.querySelectorAll('li')].map((li) => li.textContent ?? '');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('iPhone · Safari');
    expect(rows[0]).toContain('2026');
    // Two phones of the same model paired on one day stay distinguishable by time.
    expect(rows[0]).toMatch(/\d{1,2}:\d{2}/);
    expect(rows[0]).toContain('Connected now');
    // Phones paired before names were recorded still get a readable row.
    expect(rows[1]).toContain('Phone');
    expect(rows[1]).toContain('Paired before');
    expect(rows[1]).not.toContain('Connected now');
    expect(rows[2]).toContain('until the app restarts');
  });

  it('revokes only the phone whose button was pressed', () => {
    const onRevoke = vi.fn(async () => {});
    mount(onRevoke);
    const buttons = host.querySelectorAll('button');
    (buttons[1] as HTMLButtonElement).click();
    expect(onRevoke).toHaveBeenCalledExactlyOnceWith('b');
    expect(buttons[1].getAttribute('aria-label')).toBe('Revoke access for Phone');
  });

  it('shows why a revoke failed', async () => {
    mount(async () => {
      throw new Error('Remote server is not running');
    });
    (host.querySelector('button') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(host.textContent).toContain('Remote server is not running'));
  });

  it('renders nothing without paired phones', () => {
    const onRevoke = () => Promise.resolve();
    dispose = render(() => <PairedPhonesList phones={[]} onRevoke={onRevoke} />, host);
    expect(host.textContent).toBe('');
  });
});
