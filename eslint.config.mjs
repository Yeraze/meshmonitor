import js from '@eslint/js';
import { fixupPluginRules } from '@eslint/compat';
import typescript from '@typescript-eslint/eslint-plugin';
import typescriptParser from '@typescript-eslint/parser';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import { noHardcodedColor } from './scripts/eslint-rules/no-hardcoded-color.mjs';
import { noRawNumberInput } from './scripts/eslint-rules/no-raw-number-input.mjs';
import { noHardcodedUiGlyph } from './scripts/eslint-rules/no-hardcoded-ui-glyph.mjs';
import { requireRelativeImportExtension } from './scripts/eslint-rules/require-relative-import-extension.mjs';
import { stableI18nMock } from './scripts/eslint-rules/stable-i18n-mock.mjs';

const SQL_BAN_SELECTORS = [
    {
      selector: "CallExpression[callee.object.property.name='db'][callee.property.name='prepare']",
      message: "Raw SQL forbidden outside src/server/migrations/. Use Drizzle repository in src/db/repositories/. For intentional raw (bootstrap/diagnostic), add eslint-disable-next-line with reason.",
    },
    {
      selector: "CallExpression[callee.object.property.name='db'][callee.property.name='exec']",
      message: "Raw SQL forbidden outside src/server/migrations/. Use Drizzle repository in src/db/repositories/. For intentional raw (bootstrap/diagnostic), add eslint-disable-next-line with reason.",
    },
    {
      // Catches `const db = databaseService.db; db.prepare(...)` — the
      // local-variable escape hatch around the two selectors above.
      selector: "CallExpression[callee.object.name='db'][callee.property.name='prepare']",
      message: "Raw SQL forbidden outside src/server/migrations/. Use Drizzle repository in src/db/repositories/. For intentional raw (bootstrap/diagnostic), add eslint-disable-next-line with reason.",
    },
    {
      selector: "CallExpression[callee.object.name='db'][callee.property.name='exec']",
      message: "Raw SQL forbidden outside src/server/migrations/. Use Drizzle repository in src/db/repositories/. For intentional raw (bootstrap/diagnostic), add eslint-disable-next-line with reason.",
    },
    {
      selector: "CallExpression[callee.object.property.name='postgresPool'][callee.property.name='query']",
      message: "Raw SQL forbidden outside src/server/migrations/. Use Drizzle repository in src/db/repositories/. For intentional raw (bootstrap/diagnostic), add eslint-disable-next-line with reason.",
    },
    {
      selector: "CallExpression[callee.object.property.name='mysqlPool'][callee.property.name='query']",
      message: "Raw SQL forbidden outside src/server/migrations/. Use Drizzle repository in src/db/repositories/. For intentional raw (bootstrap/diagnostic), add eslint-disable-next-line with reason.",
    },
];

// Bare Meshtastic port numbers. Use PortNum from src/server/constants/meshtastic.ts.
// Name pattern: portnum / portNum / port_num prefix, or a ...PortNum suffix
// (normalizedPortNum). esquery regex literals take the `i` flag.
const PORTNUM_NAME = '/(^port_?num|port_?num$)/i';
const PORTNUM_MESSAGE =
  'Use PortNum.<NAME> from src/server/constants/meshtastic.ts instead of a bare port number.';
const PORTNUM_SELECTORS = [
  // x === 1, 1 !== x.portnum, x?.portnum == 1 ...
  ...[
    `Identifier[name=${PORTNUM_NAME}]`,
    `MemberExpression[property.name=${PORTNUM_NAME}]`,
    `ChainExpression[expression.property.name=${PORTNUM_NAME}]`,
    // Number(m.portnum) !== 1
    `CallExpression[callee.name='Number'][arguments.0.name=${PORTNUM_NAME}]`,
    `CallExpression[callee.name='Number'][arguments.0.property.name=${PORTNUM_NAME}]`,
    `CallExpression[callee.name='Number'][arguments.0.expression.property.name=${PORTNUM_NAME}]`,
  ].map((operand) => ({
    selector: `BinaryExpression[operator=/^[!=]==?$/]:has(> Literal[value=type(number)]):has(> ${operand})`,
    message: PORTNUM_MESSAGE,
  })),
  // switch (portnum) { case 1: ... }
  {
    selector: `SwitchStatement[discriminant.name=${PORTNUM_NAME}] > SwitchCase[test.value=type(number)]`,
    message: PORTNUM_MESSAGE,
  },
  {
    selector: `SwitchStatement[discriminant.property.name=${PORTNUM_NAME}] > SwitchCase[test.value=type(number)]`,
    message: PORTNUM_MESSAGE,
  },
  {
    // switch (msg?.portnum)
    selector: `SwitchStatement[discriminant.expression.property.name=${PORTNUM_NAME}] > SwitchCase[test.value=type(number)]`,
    message: PORTNUM_MESSAGE,
  },
  // { portnum: 1 }
  {
    selector: 'Property[key.name=/^port_?num$/i][value.value=type(number)]',
    message: PORTNUM_MESSAGE,
  },
  {
    selector: 'Property[key.value=/^port_?num$/i][value.value=type(number)]',
    message: PORTNUM_MESSAGE,
  },
];

export default [
  {
    ignores: [
      'dist/**',
      'coverage/**',
      'node_modules/**',
      '*.config.js',
      '*.config.ts',
      'eslint.config.mjs',
      '.eslintrc.cjs',
      'docs/**',      // VitePress site is its own project; .vitepress/cache is build output
      'examples/**',
      'protobufs/**', // git submodule — vendored
      'takpacket-sdk/**', // git submodule — vendored (ATAK V2 zstd dictionaries, #4317)
      'public/**',
    ],
  },
  {
    files: ['**/*.{ts,tsx,js,jsx,mjs,cjs}'],
    languageOptions: {
      parser: typescriptParser,
      ecmaVersion: 2020,
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.es2020,
        ...globals.node,
      },
      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
        project: './tsconfig.json',
      },
    },
    plugins: {
      '@typescript-eslint': typescript,
      'react-hooks': fixupPluginRules(reactHooks),
      'react-refresh': reactRefresh,
      'meshmonitor-ui': {
        rules: {
          'no-hardcoded-color': noHardcodedColor,
          'no-hardcoded-ui-glyph': noHardcodedUiGlyph,
          'no-raw-number-input': noRawNumberInput,
          'require-relative-import-extension': requireRelativeImportExtension,
          'stable-i18n-mock': stableI18nMock,
        },
      },
    },
    rules: {
      ...js.configs.recommended.rules,
      ...typescript.configs.recommended.rules,
      // TypeScript's own compiler reports undefined identifiers; the core rule only
      // produces false positives on ambient/type globals (NodeJS, React, vi, RequestInfo).
      // This is the standard typescript-eslint recommendation.
      'no-undef': 'off',
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',          // was 'warn' — new violations blocked; existing baselined
      'react-refresh/only-export-components': [
        'warn',
        { allowConstantExport: true },
      ],
      '@typescript-eslint/no-explicit-any': 'error',   // was 'warn' — new any blocked; existing baselined
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      'no-control-regex': 'off',
      'prefer-const': 'error',                          // was 'warn' — auto-fixed in WP2
      'no-restricted-syntax': ['error', ...SQL_BAN_SELECTORS, ...PORTNUM_SELECTORS],
    },
  },
  {
    // Migrations are allowed to use raw SQL — they predate the schema/repos.
    // Test files are allowed to use raw SQL for fixture setup/verification.
    files: [
      'src/server/migrations/**',
      'src/db/migrations.ts',
      '**/*.test.ts',
      '**/*.test.tsx',
      '**/*.spec.ts',
      '**/*.spec.tsx',
    ],
    rules: {
      'no-restricted-syntax': 'off',
    },
  },
  {
    // Test support code keeps the raw-SQL ban but may use bare port numbers.
    files: ['src/test/**', '**/test-helpers/**'],
    rules: {
      'no-restricted-syntax': ['error', ...SQL_BAN_SELECTORS],
    },
  },
  {
    files: ['**/*.js', '**/*.cjs'],
    rules: {
      '@typescript-eslint/no-var-requires': 'off',
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
  {
    // Standalone Node utility scripts and test helpers live outside tsconfig.json;
    // parse them without the type-aware project service so parser errors don't fire.
    files: [
      'scripts/**/*.{js,mjs,cjs,ts}',
      '*.{js,mjs,cjs}',
      'tests/**/*.{js,mjs,cjs,ts}',
    ],
    languageOptions: { parserOptions: { project: false } },
  },
  {
    // Phase 1.4 ratchet: components/pages must not call the network directly.
    // Use ApiService (src/services/api.ts) or a TanStack query hook. Existing
    // violations are frozen by the lint ratchet; they migrate in remediation Phase 5.
    // NOTE: this block REPLACES no-restricted-syntax for components/pages (flat-config
    // semantics). The SQL-ban selectors are not needed here — components/pages never
    // touch the DB directly.
    files: ['src/components/**', 'src/pages/**'],
    ignores: [
      '**/*.test.ts',
      '**/*.test.tsx',
      '**/*.spec.ts',
      '**/*.spec.tsx',
      'src/components/icons/**',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.name='fetch']",
          message: "Raw fetch() is banned in components/pages. Use ApiService (src/services/api.ts) or a TanStack query hook. See remediation Phase 5.",
        },
        {
          selector: "CallExpression[callee.object.name='window'][callee.property.name='fetch']",
          message: "Raw window.fetch() is banned in components/pages. Use ApiService or a query hook.",
        },
        {
          selector: "CallExpression[callee.object.name='globalThis'][callee.property.name='fetch']",
          message: "Raw globalThis.fetch() is banned in components/pages. Use ApiService or a query hook.",
        },
        ...PORTNUM_SELECTORS,
      ],
    },
  },
  {
    // #4215: app-owned interface icons must come from the typed UiIcon registry.
    // These narrow exceptions contain user-selected or on-mesh protocol content.
    files: ['src/components/**', 'src/pages/**'],
    ignores: [
      '**/*.test.ts',
      '**/*.test.tsx',
      '**/*.spec.ts',
      '**/*.spec.tsx',
      'src/components/icons/**',
      'src/components/EmojiPickerModal/**',
      'src/components/WaypointEditorModal.tsx',
      'src/components/map/layers/WaypointsLayer.tsx',
      'src/components/AutoAcknowledgeSection.tsx',
      'src/components/AutoWelcomeSection.tsx',
      'src/components/MeshCore/MeshCoreAutoAckSection.tsx',
      'src/components/meshtasticAutomationTokens.ts',
      'src/components/automations/catalog.ts',
      'src/components/automations/AutomationsPage.tsx',
    ],
    rules: {
      'meshmonitor-ui/no-hardcoded-ui-glyph': 'error',
    },
  },
  {
    // #5594: inline styles take colours from the --color-* role tokens in
    // src/App.css. A hex / rgb() / hsl() literal keeps one theme's colour under
    // every theme (#5592, #5558, #5247, #5135, #4910). Existing sites are frozen
    // by the ratchet; migrate them to a CSS module as files are touched.
    //
    // Its own rule on purpose: a second `no-restricted-syntax` block would
    // REPLACE the fetch ban above for the same files (flat-config semantics)
    // and share its ruleId, so the ratchet could not count the two apart.
    //
    // TSX only. Plain .ts palettes, canvas and map-style code hold colour as
    // data and are out of scope; SVG attributes and drawing options are skipped
    // by the rule itself. Companion check for stylesheets:
    // scripts/check-css-colors.mjs.
    files: ['src/**/*.tsx'],
    ignores: [
      '**/*.test.tsx',
      '**/*.spec.tsx',
    ],
    rules: {
      'meshmonitor-ui/no-hardcoded-color': 'error',
    },
  },
  {
    // #5649: a raw <input type="number"> bound to number state cannot be
    // cleared and can save a blank or out-of-range value. Every number field
    // goes through NumberInput, which is the one file allowed to render one.
    files: ['src/**/*.tsx'],
    ignores: [
      '**/*.test.tsx',
      '**/*.spec.tsx',
      'src/components/common/NumberInput.tsx',
    ],
    rules: {
      'meshmonitor-ui/no-raw-number-input': 'error',
    },
  },
  {
    // #4596: Node ESM does no extension inference, so an extensionless relative
    // specifier that `tsc` compiles into dist/ throws ERR_MODULE_NOT_FOUND at
    // runtime even when the target file is right beside it. tsx/Vite/Vitest all
    // resolve it, so dev and the test suite never see the failure.
    //
    // Scope mirrors tsconfig.server.json's `include` (the code compiled into
    // dist/), minus its `exclude`d test files. The two src/components entries are
    // not in that include list but are dragged into dist/ by src/utils/mapIcons.ts
    // and src/utils/tracerouteStripMeta.ts, so they share the constraint.
    files: [
      'src/server/**/*.{ts,tsx}',
      'src/services/**/*.{ts,tsx}',
      'src/utils/**/*.{ts,tsx}',
      'src/types/**/*.{ts,tsx}',
      'src/cli/**/*.{ts,tsx}',
      'src/db/**/*.{ts,tsx}',
      'src/components/map/markerIcons.ts',
      'src/components/map/popups/nodeCardModel.ts',
    ],
    ignores: ['**/*.test.ts', '**/*.test.tsx', '**/*.spec.ts', '**/*.spec.tsx'],
    rules: {
      'meshmonitor-ui/require-relative-import-extension': 'error',
    },
  },
  {
    // Type-aware: no un-awaited promises in production code.
    // Scoped to src non-test TS/TSX only (test files have project:false and
    // would crash a type-aware rule). See eslint.config.mjs test override below.
    files: ['src/**/*.ts', 'src/**/*.tsx'],
    ignores: ['**/*.test.ts', '**/*.test.tsx', '**/*.spec.ts', '**/*.spec.tsx'],
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
    },
  },
  // Test files are excluded from tsconfig.json, so disable project-based type-checking for them
  {
    files: ['**/*.test.ts', '**/*.test.tsx', '**/*.spec.ts', '**/*.spec.tsx'],
    languageOptions: {
      parserOptions: {
        project: false,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
  {
    // A react-i18next mock must hand out one stable `t`, as the real hook does.
    // A fresh `t` per render loops every effect that lists `t` in its deps
    // (PR #5473). Use createReactI18nextMock() from src/test/mockI18n.ts.
    files: ['**/*.test.ts', '**/*.test.tsx', '**/*.spec.ts', '**/*.spec.tsx', 'src/test/**/*.ts'],
    rules: {
      'meshmonitor-ui/stable-i18n-mock': 'error',
    },
  },
];
