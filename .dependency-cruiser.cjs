/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-renderer-importing-main',
      severity: 'error',
      comment:
        'Renderer (src/) must never import Electron main-process code. ' +
        'Use IPC channels instead.',
      from: {
        path: '^src/',
        // End-to-end tests that drive main-process code into the renderer; never bundled:
        // the phone client against the real phone server, and recorded agent sessions
        // through the hook pipeline into task status, and grouping by block through the
        // real Super Productivity REST client, and child updates from the real
        // notification queue into the composer.
        pathNot: [
          '^src/remote/live-updates\\.test\\.ts$',
          '^src/store/recorded-session-replay\\.test\\.ts$',
          '^src/store/superProductivityBlocks\\.client\\.test\\.tsx$',
          '^src/components/PromptInput\\.child-updates\\.client\\.test\\.tsx$',
        ],
      },
      to: {
        path: '^electron/',
        // Allow importing pure shared modules with no Node/Electron deps:
        //   - electron/ipc/channels.ts — IPC channel enum
        //   - electron/mcp/prompt-detect.ts — regex-only prompt detector reused by the renderer task-status pipeline
        //   - electron/mcp/validation.ts — string-only branch/UUID validators; the renderer
        //     shares them so it never offers a branch the IPC layer would reject
        //   - electron/shared/ — renderer-safe constants/pure helpers (no Node/Electron imports)
        //   - electron/documents/shared.ts — agent ids/labels the document workspace shows
        //   - electron/ipc/shared-types.ts, electron/remote/protocol.ts, electron/documents/types.ts —
        //     IPC/HTTP payload types; keep them free of Node/Electron imports
        pathNot: [
          '^electron/ipc/channels\\.ts',
          '^electron/mcp/prompt-detect\\.ts',
          // recorded agent frames (pure data) shared with renderer status tests
          '^electron/mcp/agent-frame-fixtures\\.ts',
          '^electron/mcp/validation\\.ts',
          '^electron/agent-hooks/status\\.ts',
          '^electron/shared/',
          '^electron/documents/shared\\.ts',
          '^electron/ipc/shared-types\\.ts',
          '^electron/remote/protocol\\.ts',
          '^electron/documents/types\\.ts',
        ],
      },
    },
    {
      name: 'no-mcp-importing-components',
      severity: 'error',
      comment: 'MCP coordinator must not import frontend components or store.',
      from: { path: '^electron/mcp/' },
      to: { path: '^src/(components|store|lib)/' },
    },
    {
      name: 'no-store-importing-components',
      severity: 'error',
      comment:
        'The store must not import components. ' +
        'Logic that both need belongs in src/store/ or src/lib/.',
      // Component tests may render what shows the state they check.
      from: { path: '^src/store/', pathNot: '\\.test\\.tsx?$' },
      to: { path: '^src/components/' },
    },
    {
      name: 'no-circular',
      severity: 'error',
      comment:
        'Circular dependencies break tree-shaking and make reasoning about startup order impossible.',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-orphans',
      severity: 'warn',
      comment: 'Orphan modules have no importers and no exports used elsewhere — likely dead code.',
      from: {
        orphan: true,
        // Test files, config files, entry points, and pure type modules are expected orphans.
        // Type-only modules (types.ts, *.d.ts) are consumed by TypeScript structurally — the
        // import graph doesn't capture all type-level usage, so they appear orphaned.
        pathNot: [
          '\\.test\\.(ts|tsx)$',
          '\\.config\\.(ts|js|cjs)$',
          '\\.d\\.ts$',
          'types\\.ts$',
          'types\\.(ts|tsx)$',
          '^src/main\\.tsx$',
          '^src/remote/main\\.tsx$',
          // Registered by URL in the phone UI rather than imported as a module.
          '^src/remote/public/sw\\.js$',
          '^electron/main\\.ts$',
          '^electron/preload\\.cjs$',
          '^electron/mcp/server\\.ts$',
          // Started as a utility process by path, not imported.
          '^electron/voice/voice-engine\\.ts$',
          // New subsystem files have no importers until coordinator PRs land
          '^electron/mcp/atomic\\.ts$',
          // Vite ambient env declarations
          '^src/vite-env\\.d\\.ts$',
        ],
      },
      to: {},
    },
  ],

  options: {
    // Count `import type` edges too, so type-only imports can't cross the boundaries above.
    tsPreCompilationDeps: true,
    doNotFollow: {
      path: 'node_modules',
    },
    moduleSystems: ['es6', 'cjs'],
    tsConfig: {
      fileName: 'tsconfig.json',
    },
    reporterOptions: {
      dot: {
        collapsePattern: 'node_modules/[^/]+',
      },
      archi: {
        collapsePattern: '^(node_modules|src/components)/[^/]+',
      },
    },
  },
};
