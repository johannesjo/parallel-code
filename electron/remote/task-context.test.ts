import { describe, expect, it } from 'vitest';
import { sanitizeRemotePr, sanitizeRemoteThreads } from './task-context.js';

describe('sanitizeRemotePr', () => {
  const url = 'https://github.com/owner/repo/pull/42';

  it('keeps a GitHub pull request with its status and babysit flag', () => {
    expect(sanitizeRemotePr({ url, label: 'CI failed', kind: 'failed', babysit: true })).toEqual({
      url,
      label: 'CI failed',
      kind: 'failed',
      babysit: true,
    });
  });

  it('drops anything that is not a GitHub pull request link', () => {
    expect(sanitizeRemotePr({ url: 'javascript:alert(1)' })).toBeUndefined();
    expect(sanitizeRemotePr({ url: 'http://github.com/owner/repo/pull/1' })).toBeUndefined();
    expect(sanitizeRemotePr({ url: 'https://u:p@github.com/owner/repo/pull/1' })).toBeUndefined();
    expect(sanitizeRemotePr({ url: 'https://github.com/owner/repo/issues/1' })).toBeUndefined();
    expect(sanitizeRemotePr('nope')).toBeUndefined();
    expect(sanitizeRemotePr(undefined)).toBeUndefined();
  });

  it('accepts pull requests on enterprise hosts', () => {
    const enterprise = 'https://git.example.com/team/app/pull/7';
    expect(sanitizeRemotePr({ url: enterprise })).toEqual({ url: enterprise });
  });

  it('drops unknown kinds, empty labels and non-true babysit flags', () => {
    expect(sanitizeRemotePr({ url, label: '', kind: 'exploded', babysit: 'yes' })).toEqual({ url });
  });
});

describe('sanitizeRemoteThreads', () => {
  it('keeps the list, cut to what a phone can show', () => {
    const row = { taskId: 't', name: 'n'.repeat(500), line: 'l'.repeat(500), extra: true };
    const threads = sanitizeRemoteThreads({
      needYou: 2,
      others: '1 working',
      groups: [{ name: 'Needs you', threads: [row, null, { name: 7 }] }, 'nope'],
    });
    expect(threads).toEqual({
      needYou: 2,
      others: '1 working',
      groups: [
        {
          name: 'Needs you',
          threads: [
            { taskId: 't', name: 'n'.repeat(200), line: 'l'.repeat(300) },
            { name: '', line: '' },
          ],
        },
      ],
    });
  });

  it('drops what is no list', () => {
    expect(sanitizeRemoteThreads(undefined)).toBeUndefined();
    expect(sanitizeRemoteThreads({ needYou: 1 })).toBeUndefined();
    expect(sanitizeRemoteThreads({ needYou: 'x', groups: [] })).toEqual({
      needYou: 0,
      others: '',
      groups: [],
    });
  });
});
