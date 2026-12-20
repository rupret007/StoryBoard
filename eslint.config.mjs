import eslint from "@eslint/js";
import tseslint from "typescript-eslint";

import bandduder from "./eslint-rules/index.mjs";
import security from "eslint-plugin-security";
// Load individual rules because the plugin entry point imports axe-core.
import ariaProps from "eslint-plugin-jsx-a11y/lib/rules/aria-props.js";
import ariaRole from "eslint-plugin-jsx-a11y/lib/rules/aria-role.js";
import altText from "eslint-plugin-jsx-a11y/lib/rules/alt-text.js";

export default tseslint.config(
  eslint.configs.recommended,
  { plugins: { bandduder } },
  ...tseslint.configs.recommended,
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.next/**",
      "**/coverage/**",
      "apps/api/src/generated/**",
      "pnpm-lock.yaml"
    ]
  },
  {
    files: ["apps/api/**/*.ts"],
    plugins: { security },
    rules: {
      "security/detect-eval-with-expression": "error",
      "security/detect-buffer-noassert": "error",
      "security/detect-new-buffer": "error"
    }
  },
  {
    files: ["apps/api/src/**/*.ts"],
    ignores: ["**/*.spec.ts", "**/*.test.ts"],
    rules: {
      "bandduder/no-provider-sdk-in-domain": "error",
      "bandduder/drafts-stay-drafts": "error"
    },
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ["apps/api/*.ts"]
        },
        tsconfigRootDir: import.meta.dirname
      }
    }
  },

  {
    files: ["apps/web/**/*.{ts,tsx}"],
    plugins: { "jsx-a11y": { rules: { "aria-props": ariaProps, "aria-role": ariaRole, "alt-text": altText } } },
    rules: {
      "jsx-a11y/aria-props": "error",
      "jsx-a11y/aria-role": "error",
      "jsx-a11y/alt-text": "error",
      "bandduder/no-raw-palette": "error"
    },
    languageOptions: {
      parserOptions: {
        ecmaFeatures: { jsx: true },
        projectService: {
          allowDefaultProject: ["apps/web/*.ts", "apps/web/*.tsx"]
        },
        tsconfigRootDir: import.meta.dirname
      }
    }
  },
  {
    files: ["packages/*/src/**/*.ts"],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname
      }
    }
  }
);
