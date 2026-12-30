// ESLint flat configuration for the whole workspace. Formatting is Prettier's job (see .prettierrc.json).
import js from '@eslint/js';
import nextPlugin from '@next/eslint-plugin-next';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.next/**',
      '**/.turbo/**',
      '**/coverage/**',
      'test-results/**',
      'apps/web/next-env.d.ts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      // Underscore-prefixed names mark values that are intentionally unused.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true },
      ],
      // `catch {}` is used on purpose where a failure is expected and has no follow-up (for example optional cleanup).
      'no-empty': ['error', { allowEmptyCatch: true }],
      // Input sanitisers match control characters and non-breaking spaces deliberately.
      'no-control-regex': 'off',
      'no-irregular-whitespace': [
        'error',
        { skipStrings: true, skipTemplates: true, skipRegExps: true, skipComments: true },
      ],
      // The API turns low-level errors into HTTP exceptions with a safe message; the original must not leak.
      'preserve-caught-error': 'off',
    },
  },
  {
    // NestJS API, database package, scripts and tests run on Node.js.
    files: ['apps/api/**', 'packages/**', 'scripts/**', 'tests/**', 'deploy/**', '*.mjs'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks, '@next/next': nextPlugin },
    languageOptions: { globals: { ...globals.browser } },
    settings: { next: { rootDir: 'apps/web' } },
    rules: {
      ...nextPlugin.configs.recommended.rules,
      ...nextPlugin.configs['core-web-vitals'].rules,
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      // Images are user uploads served through short-lived signed storage URLs, which next/image cannot optimise.
      '@next/next/no-img-element': 'off',
      // The app is a single catch-all App Router route; there is no pages directory.
      '@next/next/no-html-link-for-pages': 'off',
    },
  },
  {
    // Integration tests and migration guards share copied set-up blocks that declare more than each suite uses.
    files: ['tests/**'],
    rules: { '@typescript-eslint/no-unused-vars': 'off', 'no-unassigned-vars': 'off' },
  },
  {
    files: ['apps/web/public/sw.js'],
    languageOptions: { globals: { ...globals.serviceworker } },
  },
  {
    // CommonJS test files load TypeScript sources through the compiler API.
    files: ['**/*.cjs'],
    languageOptions: { sourceType: 'commonjs', globals: { ...globals.node } },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  prettier,
);
