// Mirrors Jarvis/config/coding-styles.yaml
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import stylistic from '@stylistic/eslint-plugin';
import globals from 'globals';

export default tseslint.config(
    { ignores: ['dist/', 'coverage/', 'node_modules/', '*.config.js'] },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        files: ['**/*.ts'],
        languageOptions: {
            globals: { ...globals.node, ...globals.jest },
        },
        plugins: { '@stylistic': stylistic },
        rules: {
            // Single-statement bodies: no braces, statement on the next line
            'curly': ['error', 'multi', 'consistent'],
            '@stylistic/nonblock-statement-body-position': ['error', 'below'],

            'prefer-const': 'error',
            'no-var': 'error',
            'prefer-template': 'warn',
            '@typescript-eslint/no-explicit-any': 'warn',
            '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],

            '@stylistic/indent': ['error', 4, { SwitchCase: 1 }],
            '@stylistic/quotes': ['error', 'single', { avoidEscape: true }],
            '@stylistic/semi': ['error', 'always'],
            '@stylistic/comma-dangle': ['error', 'always-multiline'],
            '@stylistic/brace-style': ['error', '1tbs', { allowSingleLine: true }],
            '@stylistic/keyword-spacing': 'error',
            '@stylistic/space-before-blocks': 'error',
            '@stylistic/object-curly-spacing': ['error', 'always'],
            '@stylistic/no-trailing-spaces': 'error',
            '@stylistic/eol-last': 'error',
        },
    },
);
