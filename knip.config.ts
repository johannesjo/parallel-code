import type { KnipConfig } from 'knip';

const config: KnipConfig = {
  entry: [
    'electron/main.ts',
    'electron/preload.cjs',
    'electron/mcp/server.ts',
    // Started as a utility process by path, not imported.
    'electron/voice/voice-engine.ts',
    'src/investigation/demo/dev.tsx',
    // Reached from page.html's script tag, which the `?viz-page` import bundles.
    'src/viz/star-map-3d/main.ts',
  ],
  project: ['electron/**/*.ts', 'src/**/*.{ts,tsx}', 'vite.solid.ts'],
  // Ambient module types: the compiler picks them up, nothing imports them.
  ignore: ['electron/voice/sherpa-onnx-node.d.ts'],
  ignoreBinaries: [
    // Optional security tooling invoked from npm scripts; installed on demand.
    'semgrep',
    'gitleaks',
    // Shell builtin, not a binary: the build script sets `umask 022` so files the
    // packaging targets generate are world-readable (see scripts/after-pack.cjs).
    'umask',
  ],
  // Test files are allowed to have unused exports (test helpers, fixtures).
  ignoreExportsUsedInFile: true,
};

export default config;
