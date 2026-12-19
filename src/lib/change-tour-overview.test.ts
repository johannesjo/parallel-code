import { describe, expect, it } from 'vitest';
import { buildChangeOverviewPrompt, parseChangeOverview } from './change-tour-overview';
import { CHANGE_VERIFY_LABEL, type TourStop } from './change-tour';
import { GIST_LABEL } from './understanding-tour';
import { parseUnifiedDiff } from './unified-diff-parser';

const files = parseUnifiedDiff(
  [
    'diff --git a/upload.ts b/upload.ts\n@@ -1 +1 @@\n-old\n+new\n',
    'diff --git a/server.ts b/server.ts\n@@ -1 +1 @@\n-old\n+new\n',
  ].join(''),
);
const stops: TourStop[] = [
  {
    title: 'Uploads retry on 429',
    explanation: `The client waits and tries again. ${'x'.repeat(600)}`,
    tone: 'neutral',
    locations: [{ filePath: 'upload.ts', line: 1 }],
  },
  {
    label: 'SERVER',
    title: 'The server sends Retry-After',
    explanation: 'It names the wait.',
    tone: 'important',
    locations: [{ filePath: 'server.ts', line: 1 }],
  },
];

describe('change tour overview', () => {
  it('maps the whole change from every part’s stops and the file list, not the diff', () => {
    const prompt = buildChangeOverviewPrompt({
      taskName: 'Retry uploads',
      stops,
      files,
      options: {
        instructions: 'Start with the server',
        intent: { request: 'Stop failing on 429' },
      },
    });
    expect(prompt).toContain('Uploads retry on 429');
    expect(prompt).toContain('The server sends Retry-After');
    expect(prompt).toContain(JSON.stringify('M upload.ts\nM server.ts'));
    expect(prompt).toContain('gist opens the tour');
    expect(prompt).toContain('it never retells a single stop');
    expect(prompt).toContain('"Start with the server"');
    expect(prompt).toContain('{"request":"Stop failing on 429"}');
    // Enough of each stop to place it, never its whole text.
    expect(prompt).toContain(`The client waits and tries again. ${'x'.repeat(366)}"`);
    expect(prompt).not.toContain('x'.repeat(367));
    expect(prompt).not.toContain('+new');
    expect(prompt).not.toContain('read-only tools');
    expect(
      buildChangeOverviewPrompt({ taskName: 'T', stops, files, options: { readsCode: true } }),
    ).toContain('read the repository with read-only tools');
  });

  it('reads the opening and closing cards, keeping only locations inside the diff', () => {
    const response = JSON.stringify({
      gist: {
        title: 'Uploads survive rate limits',
        explanation: 'The server names a wait and the client honours it.',
        diagram: { kind: 'text', source: 'server -> upload' },
      },
      verify: {
        title: 'Check the wait is capped',
        explanation: 'A huge Retry-After must not hang uploads.',
        locations: [
          { filePath: 'upload.ts', line: 1 },
          { filePath: 'invented.ts', line: 1 },
        ],
      },
    });
    expect(parseChangeOverview(`Here it is:\n${response}`, files)).toEqual({
      gist: {
        label: GIST_LABEL,
        title: 'Uploads survive rate limits',
        explanation: 'The server names a wait and the client honours it.',
        tone: 'neutral',
        locations: [],
        diagram: { kind: 'text', source: 'server -> upload' },
      },
      verify: {
        label: CHANGE_VERIFY_LABEL,
        title: 'Check the wait is capped',
        explanation: 'A huge Retry-After must not hang uploads.',
        tone: 'important',
        locations: [{ filePath: 'upload.ts', line: 1 }],
      },
    });
  });

  it('rejects a response with no overview object', () => {
    // The controller then shows the stops alone, so only the throw matters here.
    expect(() => parseChangeOverview('No JSON here', files)).toThrow();
  });
});
