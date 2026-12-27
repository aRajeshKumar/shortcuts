import tsParser from '@typescript-eslint/parser';
import tsPlugin from '@typescript-eslint/eslint-plugin';

// The dashboard shows its text through src/i18n/locales.
const DASHBOARD_FILES = ['packages/coc-dashboard/src/**/*.{ts,tsx}'];
const UI_TEXT_MESSAGE = "Text people read belongs in src/i18n/locales/<language>/<area>.json. Use tr('area.key') or <Tr>.";

export default [
    {
        ignores: ['**/out/**', '**/dist/**', '**/*.d.ts'],
    },
    {
        files: ['**/*.ts', '**/*.tsx', '**/*.mts', '**/*.cts'],
        languageOptions: {
            parser: tsParser,
            ecmaVersion: 2022,
            sourceType: 'module',
        },
        plugins: {
            '@typescript-eslint': tsPlugin,
        },
        rules: {
            '@typescript-eslint/naming-convention': 'warn',
            curly: 'warn',
            eqeqeq: 'warn',
            'no-throw-literal': 'warn',
            semi: 'off',
        },
    },
    {
        files: DASHBOARD_FILES,
        rules: {
            'no-restricted-syntax': [
                'error',
                { selector: 'JSXText[value=/[A-Za-z]{2}/]', message: UI_TEXT_MESSAGE },
                {
                    selector: 'JSXAttribute[name.name=/^(title|placeholder|aria-label|alt|label|hint|description|name)$/] > Literal[value=/[A-Z][a-z]/]',
                    message: UI_TEXT_MESSAGE,
                },
            ],
        },
    },
];
