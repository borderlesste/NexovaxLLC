// ESLint 9 (flat config) with Next.js' rules: core web vitals, React hooks, accessibility (jsx-a11y) and TypeScript.
// Run with `pnpm --filter @rd/frontend lint`; CI fails on errors, warnings are reported.
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FlatCompat } from '@eslint/eslintrc';

const compat = new FlatCompat({ baseDirectory: dirname(fileURLToPath(import.meta.url)) });

const config = [
  { ignores: ['.next/**', 'node_modules/**', 'public/**', 'next-env.d.ts'] },
  ...compat.extends('next/core-web-vitals', 'next/typescript'),
  {
    rules: {
      // API payloads are typed loosely on purpose for now (≈500 uses); tracked as technical debt, not a lint failure.
      '@typescript-eslint/no-explicit-any': 'off',
      // Images are served unoptimized (next.config: images.unoptimized), so next/image adds nothing.
      '@next/next/no-img-element': 'off',
      // `cond ? a() : b()` and `ok && run()` are the house style for event handlers.
      '@typescript-eslint/no-unused-expressions': ['error', { allowShortCircuit: true, allowTernary: true }],
      // Cancel in window.prompt() is easy to take for an empty answer: use ReasonDialog (or a Dialog) instead.
      'no-restricted-globals': ['error', { name: 'prompt', message: 'Use ReasonDialog: Cancel must not run the action.' }],
      'no-restricted-properties': ['error', { object: 'window', property: 'prompt', message: 'Use ReasonDialog: Cancel must not run the action.' }],
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true }],
    },
  },
];

export default config;
