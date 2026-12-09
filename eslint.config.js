import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import solid from 'eslint-plugin-solid/configs/typescript';
import * as tsParser from '@typescript-eslint/parser';
import eslintConfigPrettier from 'eslint-config-prettier/flat';

export default [
  // Ignore build output
  {
    ignores: [
      'dist/**',
      'dist-electron/**',
      'dist-remote/**',
      'release/**',
      'android/.gradle/**',
      'android/**/build/**',
      'node_modules/**',
      '.worktrees/**',
      '.claude/**',
      // Local scratch space (UI preview harnesses, throwaway scripts) — not source.
      '.tmp/**',
      // Build config is excluded from electron tsconfig; ignore the config and its test.
      'electron/vite.config.electron.ts',
      'electron/vite.config.electron.test.ts',
      'electron/vite.viz-page.ts',
      'electron/vite.viz-page.test.ts',
    ],
  },

  // Base JS recommended rules
  js.configs.recommended,

  // TypeScript strict rules (non-type-checked to avoid perf cost in CI)
  ...tseslint.configs.strict,

  // SolidJS-specific rules for TSX files
  {
    files: ['src/**/*.{ts,tsx}'],
    ...solid,
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        project: './tsconfig.json',
      },
    },
  },

  // Electron backend files use Node tsconfig
  {
    files: ['electron/**/*.ts'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        project: './electron/tsconfig.json',
      },
    },
  },

  // Custom strict rules
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      // Prevent `any` — use `unknown` instead
      '@typescript-eslint/no-explicit-any': 'error',

      // Require explicit return types on exported functions
      '@typescript-eslint/explicit-module-boundary-types': 'off',

      // No unused variables (underscore prefix allowed for intentional skips)
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],

      // Consistency
      'prefer-const': 'error',
      'no-var': 'error',
      eqeqeq: ['error', 'always'],
      curly: ['error', 'multi-line'],

      // No console.log (allow warn/error for legitimate error reporting)
      'no-console': ['warn', { allow: ['warn', 'error'] }],

      // Prevent non-null assertions (prefer explicit checks)
      '@typescript-eslint/no-non-null-assertion': 'warn',
    },
  },

  // SolidJS store files use `produce()` which provides a mutable draft where
  // `delete` on dynamic keys is the intended API for removing store entries.
  {
    files: ['src/store/**/*.ts'],
    rules: {
      '@typescript-eslint/no-dynamic-delete': 'off',
    },
  },

  // Showcase and benchmark scripts are command-line tools that report on stdout.
  {
    files: ['scripts/showcase/**/*.ts', 'scripts/bench/**/*.ts'],
    rules: {
      'no-console': 'off',
    },
  },

  // The look generator is a command-line tool: it reports what it wrote or why it
  // refused, which is the whole output of a --check run in CI.
  {
    files: ['scripts/generate-android-looks.mjs', 'scripts/generate-android-project-icons.mjs'],
    languageOptions: {
      globals: {
        console: 'readonly',
      },
    },
    rules: {
      'no-console': 'off',
    },
  },

  // CJS files (electron/preload.cjs): allow require(), CommonJS globals
  {
    files: ['**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: {
        require: 'readonly',
        module: 'readonly',
        exports: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly',
        process: 'readonly',
      },
    },
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },

  // Disable rules that conflict with Prettier (must be last)
  eslintConfigPrettier,
];
