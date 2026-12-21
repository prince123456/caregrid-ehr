import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/generated/**",
      "**/coverage/**",
      "**/.next/**",
      "**/out/**",
      "**/next-env.d.ts",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      // PHI must go through the redacting logger, never console.
      "no-console": "error",
    },
  },
  {
    files: ["**/scripts/**", "**/*.config.*", "**/test/**"],
    rules: { "no-console": "off" },
  },
);
