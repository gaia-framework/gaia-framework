import globals from "globals";
import js from "@eslint/js";
import typescriptParser from "@typescript-eslint/parser";
import typescriptPlugin from "@typescript-eslint/eslint-plugin";
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tsconfigRootDir = dirname(fileURLToPath(import.meta.url));

export default [
  js.configs.recommended,
  {
    files: ["src/**/*.ts", "scripts/**/*.ts", "knexfile.ts"],
    languageOptions: {
      parser: typescriptParser,
      parserOptions: {
        project: [join(tsconfigRootDir, "tsconfig.json")],
        tsconfigRootDir,
      },
      globals: {
        ...globals.node,
        ...globals.mocha
      }
    },
    plugins: {
      "@typescript-eslint": typescriptPlugin,
    },
    rules: {
      ...typescriptPlugin.configs.recommended.rules,
      "@typescript-eslint/no-explicit-any": "off",
      "no-undef": "off",
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { "argsIgnorePattern": "^_", "varsIgnorePattern": "^_" }
      ]
    },
  },
  {
    files: ["test/**/*.ts"],
    languageOptions: {
      parser: typescriptParser,
      parserOptions: {
        project: [join(tsconfigRootDir, "test", "tsconfig.json")],
        tsconfigRootDir,
      },
      globals: {
        ...globals.node,
        ...globals.mocha
      }
    },
    plugins: {
      "@typescript-eslint": typescriptPlugin,
    },
    rules: {
      ...typescriptPlugin.configs.recommended.rules,
      "@typescript-eslint/no-explicit-any": "off",
      "no-undef": "off",
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { "argsIgnorePattern": "^_", "varsIgnorePattern": "^_" }
      ]
    },
  },
  {
    files: ["src/**/*.test.ts", "test/**/*.ts"],
    rules: {
      "@typescript-eslint/no-unused-expressions": "off",
    },
  },
  {
    files: [
      "test/acceptance/code/identity/browser-mfa.ts",
      "test/acceptance/code/identity/tls-mfa.ts",
      "test/acceptance/code/workspace/Browser.test.ts",
      "test/acceptance/code/workspace/managed-browser.ts",
    ],
    languageOptions: {
      parserOptions: {
        project: [join(tsconfigRootDir, "test/acceptance/code/tsconfig.json")],
      },
    },
  },
  {
    files: ["test/acceptance/realtime/browser/**/*.ts"],
    languageOptions: {
      parserOptions: {
        project: [join(tsconfigRootDir, "test/acceptance/realtime/browser/tsconfig.json")],
      },
      globals: globals.browser,
    },
  },
];
