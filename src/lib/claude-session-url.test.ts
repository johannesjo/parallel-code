import { describe, expect, it } from 'vitest';
import {
  isClaudeSessionId,
  isClaudeSessionUrl,
  lastPrintedClaudeSessionId,
  parseClaudeSessionUrl,
  parseTeleportRepoMismatch,
  parseTeleportTarget,
} from './claude-session-url';

describe('parseClaudeSessionUrl', () => {
  it('extracts the session id from a web session URL', () => {
    expect(parseClaudeSessionUrl('https://claude.ai/code/session_011CUabcXYZ')).toBe(
      'session_011CUabcXYZ',
    );
    expect(parseClaudeSessionUrl('  https://claude.ai/code/session_01Ab/?x=1#y \n')).toBe(
      'session_01Ab',
    );
  });

  it('rejects other hosts, paths and schemes', () => {
    expect(parseClaudeSessionUrl('https://evil.example/code/session_01Ab')).toBeNull();
    expect(parseClaudeSessionUrl('http://claude.ai/code/session_01Ab')).toBeNull();
    expect(parseClaudeSessionUrl('https://claude.ai/chat/session_01Ab')).toBeNull();
    expect(parseClaudeSessionUrl('https://claude.ai/code')).toBeNull();
    expect(parseClaudeSessionUrl('https://claude.ai/code/session_01Ab/extra')).toBeNull();
    expect(parseClaudeSessionUrl('https://user@claude.ai/code/session_01Ab')).toBeNull();
    expect(parseClaudeSessionUrl('not a url')).toBeNull();
  });

  it('rejects ids that could be read as CLI flags or carry odd characters', () => {
    expect(parseClaudeSessionUrl('https://claude.ai/code/--dangerously-skip')).toBeNull();
    expect(parseClaudeSessionUrl('https://claude.ai/code/session_a%20b')).toBeNull();
    expect(isClaudeSessionUrl('https://github.com/o/r/pull/1')).toBe(false);
  });
});

describe('parseTeleportTarget', () => {
  it('teleports a session link into that session', () => {
    expect(parseTeleportTarget('https://claude.ai/code/session_011CUabcXYZ')).toEqual({
      sessionId: 'session_011CUabcXYZ',
    });
  });

  it("browses the CLI's picker for the sessions list link", () => {
    expect(parseTeleportTarget('https://claude.ai/code')).toEqual({});
  });

  it('ignores other links', () => {
    expect(parseTeleportTarget('https://claude.ai/code/')).toBeNull();
    expect(parseTeleportTarget('https://github.com/acme/web/pull/1')).toBeNull();
  });
});

describe('parseTeleportRepoMismatch', () => {
  it('reads the repo from the CLI error, bold or plain', () => {
    expect(
      parseTeleportRepoMismatch([
        'You must run claude --teleport session_01Ab from a checkout of \x1b[1macme/web.app\x1b[22m.',
        'This repo is acme/other.',
      ]),
    ).toBe('web.app');
    expect(
      parseTeleportRepoMismatch([
        'You must run claude --teleport session_01Ab from a checkout of ghe.example.com/acme/api.',
      ]),
    ).toBe('api');
  });

  it('ignores other output', () => {
    expect(parseTeleportRepoMismatch(['Error: session not found'])).toBeNull();
    expect(parseTeleportRepoMismatch([])).toBeNull();
  });
});

describe('isClaudeSessionId', () => {
  it('accepts session ids and nothing that could be read as a flag', () => {
    expect(isClaudeSessionId('session_01Ab-c_d')).toBe(true);
    expect(isClaudeSessionId('--help')).toBe(false);
    expect(isClaudeSessionId('session_')).toBe(false);
    expect(isClaudeSessionId(42)).toBe(false);
  });
});

const ID = '01Rqkmg4Kxn5ALpRf9hZQTXL';
const OLD = '01AAAAAAAAAAAAAAAAAAAAAA';

describe('lastPrintedClaudeSessionId', () => {
  it('finds the last session link in terminal output', () => {
    expect(
      lastPrintedClaudeSessionId(
        `old https://claude.ai/code/session_${OLD}\r\n\x1b[2mView it at https://claude.ai/code/session_${ID}\x1b[0m\r\n`,
      ),
    ).toBe(`session_${ID}`);
  });

  it('reads a link inside an OSC 8 hyperlink', () => {
    expect(
      lastPrintedClaudeSessionId(
        '\x1b]8;;https://claude.ai/code/session_osc\x1b\\session\x1b]8;;\x1b\\',
      ),
    ).toBe('session_osc');
  });

  it('waits for the end of a link cut off at the end of a chunk', () => {
    expect(lastPrintedClaudeSessionId(`View it at https://claude.ai/code/session_${ID}`)).toBe(
      undefined,
    );
  });

  it('does not read a link wrapped onto the next line as a shorter id', () => {
    const wrapped = `View it at https://claude.ai/code/session_${ID.slice(0, 10)}\r\n${ID.slice(10)}\r\n`;
    expect(lastPrintedClaudeSessionId(wrapped)).toBe(undefined);
  });

  it('prefers the OSC 8 target over wrapped text', () => {
    const text = `\x1b]8;;https://claude.ai/code/session_${ID}\x07https://claude.ai/code/session_${ID.slice(0, 22)}\r\n${ID.slice(22)}\x1b]8;;\x07\r\n`;
    expect(lastPrintedClaudeSessionId(text)).toBe(`session_${ID}`);
  });

  it('ignores other claude.ai links', () => {
    expect(lastPrintedClaudeSessionId('see https://claude.ai/code/routines now')).toBe(undefined);
  });
});
