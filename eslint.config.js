import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import solid from 'eslint-plugin-solid/configs/typescript';
import eslintConfigPrettier from 'eslint-config-prettier/flat';
import { FILE_LIMITS, MAX_LINES } from './eslint.size-limits.js';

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
    ],
  },

  // Base JS recommended rules
  js.configs.recommended,

  // TypeScript strict rules. Deliberately not the type-checked variants, and no
  // parserOptions.project: building the TypeScript programs more than doubles a
  // cold lint, and none of these rules (nor eslint-plugin-solid) use type info.
  ...tseslint.configs.strict,

  // SolidJS-specific rules for TSX files
  {
    files: ['src/**/*.{ts,tsx}'],
    ...solid,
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

  // Large files must not grow; eslint.size-limits.js says what to do instead.
  {
    files: ['**/*.{ts,tsx,js,cjs,mjs}'],
    ignores: ['**/*.test.{ts,tsx,mjs}'],
    rules: { 'max-lines': ['error', MAX_LINES] },
  },
  ...Object.entries(FILE_LIMITS).map(([file, limit]) => ({
    files: [file],
    rules: { 'max-lines': ['error', limit] },
  })),

  // Disable rules that conflict with Prettier (must be last)
  eslintConfigPrettier,
];
